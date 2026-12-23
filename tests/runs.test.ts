import { expect, test } from "bun:test";
import * as Domain from "@alchemy.run/domain";
import * as Verify from "@alchemy.run/domain/Verify";
import { BunServices } from "@effect/platform-bun";
import { Effect, Fiber, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { RunLog, runsModelLayer } from "../src/runs/index.ts";
import { Runs, RunsApi } from "../src/runs/internal/model.ts";
import { RecordedAbility, RootRunId, RunId } from "../src/runs/schemas.ts";

class Broken extends Schema.TaggedError<Broken>()("Broken", {}) {}

const freshLayer = () =>
  RunLog.layer.pipe(
    Layer.provide(runsModelLayer.pipe(Layer.provide(Domain.InMemory))),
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
      const runs = yield* RunsApi.clientInProcess;
      const random = yield* SecureRandom.SecureRandom;
      const ids = yield* Effect.replicateEffect(random.uuidV7(), 7);
      const ability = RecordedAbility.make("late");
      const start = (id: string, rootId: string) =>
        runs
          .StartRun({
            runId: RunId.make(id),
            rootId: RootRunId.make(rootId),
            ability,
            parentId: null,
            startedAt: "2026-01-01T00:00:00.000Z",
          })
          .pipe(Effect.map(({ stream, version }) => ({ stream, version })));

      const roots = yield* Effect.forEach(ids.toReversed(), (id) =>
        start(id, id),
      );
      const history = yield* runs.AbilityHistory.get(ability, {
        atLeast: roots,
      });
      expect(history?.rootIds.map(String)).toEqual(ids.slice(-5));

      const [first = "", second = "", third = ""] =
        yield* Effect.replicateEffect(random.uuidV7(), 3);
      const steps = yield* Effect.forEach([third, first, second], (id) =>
        start(id, first),
      );
      const tree = yield* runs.RunTree.get(RootRunId.make(first), {
        atLeast: steps,
      });
      expect(tree?.runs.map(({ runId }) => String(runId))).toEqual([
        first,
        second,
        third,
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          runsModelLayer.pipe(Layer.provide(Domain.InMemory)),
          SecureRandom.layerWebCrypto,
        ),
      ),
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

test(
  "the run model keeps its rules in every history Domain explores",
  () =>
    Effect.runPromise(
      Verify.model(Runs, {
        apis: [RunsApi],
        source: new URL("../src/runs/internal/model.ts", import.meta.url),
      }).pipe(Effect.asVoid, Effect.provide(BunServices.layer)),
    ),
  60_000,
);
