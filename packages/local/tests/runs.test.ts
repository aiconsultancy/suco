import { expect, test } from "bun:test";
import { Effect, Fiber, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import {
  RecordedAbility,
  RootRunId,
  RunId,
  RunLog,
  type RunNode,
} from "suco/runs";
import { memoryHistoryLayer } from "../src/index.ts";
import { memoryRunsLayer } from "../src/internal/runs.ts";
import { RunStore } from "../src/internal/store.ts";

class Broken extends Schema.TaggedError<Broken>()("Broken", {}) {}

const freshLayer = () =>
  memoryHistoryLayer(1_000_000).pipe(
    Layer.provide(SecureRandom.layerWebCrypto),
  );

test("nested and parallel runs form one tree under their root", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      const leaves = Effect.all(
        [
          log.record("leaf", Effect.void),
          log.record("leaf", Broken.make()).pipe(Effect.ignore),
        ],
        { concurrency: "unbounded" },
      );
      yield* log.record("root", log.record("middle", leaves));

      const [run] = yield* log.recent("root");
      const steps = run?.steps ?? [];
      const stepsOf = (ability: string) =>
        steps.filter((step) => step.ability === ability);
      const [root] = stepsOf("root");
      const [middle] = stepsOf("middle");

      expect(steps).toHaveLength(4);
      expect(root?.parentId).toBeNull();
      expect(middle?.parentId).toBe(root?.runId ?? null);
      expect(
        stepsOf("leaf").map(({ parentId }) => parentId === middle?.runId),
      ).toEqual([true, true]);
      expect(
        stepsOf("leaf")
          .map(({ status, reason }) => `${status}:${String(reason)}`)
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual(["failed:Broken", "succeeded:null"]);
      expect(yield* log.recent("leaf")).toEqual([
        { rootId: run?.rootId ?? expect.any(String), steps },
      ]);
    }).pipe(Effect.provide(freshLayer())),
  ));

test("a defect fails its run and still reaches the caller", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      const exit = yield* log
        .record("bug", Effect.die("boom"))
        .pipe(Effect.exit);
      expect(exit._tag).toBe("Failure");
      const [run] = yield* log.recent("bug");
      expect(run?.steps).toMatchObject([
        { status: "failed", reason: "defect" },
      ]);
    }).pipe(Effect.provide(freshLayer())),
  ));

test("a run is complete in the history as soon as it returns", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      const statuses = yield* Effect.forEach([1, 2, 3], () =>
        log.record("quick", Effect.void).pipe(
          Effect.andThen(log.recent("quick")),
          Effect.map((runs) => runs.at(-1)?.steps.at(0)?.status),
        ),
      );
      expect(statuses).toEqual(["succeeded", "succeeded", "succeeded"]);
      expect(yield* log.recent("quick")).toHaveLength(3);
    }).pipe(Effect.provide(freshLayer())),
  ));

test("one large composite does not push other runs out of the history", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      const leaf = log.record("leaf", Effect.void);
      yield* Effect.replicateEffect(leaf, 3);
      yield* log.record("wide", Effect.replicateEffect(leaf, 25));

      const runs = yield* log.recent("leaf");
      expect(runs.map(({ steps }) => steps.length)).toEqual([1, 1, 1, 26]);
    }).pipe(Effect.provide(freshLayer())),
  ));

test("the history is in the order that runs started, not the order they arrived", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* RunStore;
      const random = yield* SecureRandom.SecureRandom;
      const newIds = (count: number) =>
        Effect.replicateEffect(random.uuidV7(), count);
      const start = (ability: string, id: string, root: string) =>
        store.apply(() => [
          {
            runId: RunId.make(id),
            rootId: RootRunId.make(root),
            ability: RecordedAbility.make(ability),
            parentId: null,
            startedAt: "2026-01-01T00:00:00.000Z",
            status: "running",
            reason: null,
          },
        ]);

      const ids = yield* newIds(7);
      yield* Effect.forEach(ids.toReversed(), (id) => start("late", id, id));
      const history = yield* store.latest("late");
      expect(history.map(({ rootId }) => String(rootId))).toEqual(
        ids.slice(-5),
      );

      const [first = "", second = "", third = ""] = yield* newIds(3);
      yield* Effect.forEach([third, first, second], (id) =>
        start("steps", id, first),
      );
      const [tree] = yield* store.latest("steps");
      expect(tree?.steps.map(({ runId }) => String(runId))).toEqual([
        first,
        second,
        third,
      ]);
    }).pipe(
      Effect.provide([memoryRunsLayer(1_000_000), SecureRandom.layerWebCrypto]),
    ),
  ));

test("an interrupted run is recorded as interrupted", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      for (const delay of [0, 1, 2, 5, 10, 20]) {
        const fiber = yield* Effect.forkChild(
          log.record("endless", Effect.never),
        );
        yield* Effect.replicateEffect(Effect.yieldNow, delay);
        yield* Fiber.interrupt(fiber);
      }
      const runs = yield* log.recent("endless");
      expect(runs.length).toBeGreaterThan(0);
      for (const { steps } of runs) {
        expect(steps).toMatchObject([
          { status: "failed", reason: "interrupted" },
        ]);
      }
    }).pipe(Effect.provide(freshLayer())),
  ));

test("a run starts once, and ends once after that", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* RunStore;
      const id = "01900000-0000-7000-8000-000000000001";
      const lost = "01900000-0000-7000-8000-000000000002";
      const run = (runId: string, status: RunNode["status"]): RunNode => ({
        runId: RunId.make(runId),
        rootId: RootRunId.make(runId),
        ability: RecordedAbility.make("work"),
        parentId: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        status,
        reason: status === "failed" ? "Broken" : null,
      });
      const statuses = store
        .latest("work")
        .pipe(
          Effect.map((runs) =>
            runs.flatMap(({ steps }) => steps.map((step) => step.status)),
          ),
        );
      // The end of a run is refused if its start was lost.
      yield* store.apply(() => [run(lost, "succeeded")]);
      expect(yield* statuses).toEqual([]);
      yield* store.apply(() => [
        run(id, "running"),
        { ...run(id, "running"), startedAt: "2026-02-02T00:00:00.000Z" },
        run(id, "failed"),
      ]);
      yield* store.apply(() => [run(id, "running"), run(id, "succeeded")]);
      expect(yield* store.latest("work")).toMatchObject([
        {
          steps: [
            {
              startedAt: "2026-01-01T00:00:00.000Z",
              status: "failed",
              reason: "Broken",
            },
          ],
        },
      ]);
    }).pipe(Effect.provide(memoryRunsLayer(1_000_000))),
  ));
