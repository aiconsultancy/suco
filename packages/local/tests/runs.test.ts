import { expect, test } from "bun:test";
import { Effect, Fiber, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import {
  RecordedAbility,
  RootRunId,
  RunId,
  RunLog,
  type StoredRun,
} from "suco/runs";
import { memoryHistoryLayer } from "../src/index.ts";
import { memoryRunsLayer } from "../src/internal/runs.ts";
import { RunStore } from "../src/internal/store.ts";

const freshLayer = () =>
  memoryHistoryLayer(1_000_000).pipe(
    Layer.provide(SecureRandom.layerWebCrypto),
  );

test("defects and interrupts are recorded with their reason while preserving caller failure", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      const exit = yield* log
        .record("bug", Effect.die("boom"))
        .pipe(Effect.exit);
      expect(exit._tag).toBe("Failure");
      expect((yield* log.recent({ ability: "bug" }))[0]?.steps).toMatchObject([
        { status: "failed", reason: "defect" },
      ]);

      for (const delay of [0, 1, 5, 15]) {
        const fiber = yield* Effect.forkChild(
          log.record("endless", Effect.never),
        );
        yield* Effect.replicateEffect(Effect.yieldNow, delay);
        yield* Fiber.interrupt(fiber);
      }
      const runs = yield* log.recent({ ability: "endless" });
      expect(runs.length).toBeGreaterThan(0);
      for (const { steps } of runs) {
        expect(steps).toMatchObject([
          { status: "failed", reason: "interrupted" },
        ]);
      }
    }).pipe(Effect.provide(freshLayer())),
  ));

test("runs sort by start ID, start once, and end once after starting", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* RunStore;
      const random = yield* SecureRandom.SecureRandom;
      const node = (
        ability: string,
        runId: string,
        rootId: string,
        status: StoredRun["status"],
        startedAt = "2026-01-01T00:00:00.000Z",
      ): StoredRun => ({
        session: null,
        trace: null,
        runId: RunId.make(runId),
        rootId: RootRunId.make(rootId),
        ability: RecordedAbility.make(ability),
        parentId: null,
        startedAt,
        status,
        reason: status === "failed" ? "Broken" : null,
      });

      const ids = yield* Effect.replicateEffect(random.uuidV7(), 7);
      yield* Effect.forEach(ids.toReversed(), (id) =>
        store.apply(() => [node("late", id, id, "running")]),
      );
      expect(
        (yield* store.latest({ ability: "late" })).map((r) => String(r.rootId)),
      ).toEqual(ids.slice(-5));

      const [first = "", second = "", third = ""] =
        yield* Effect.replicateEffect(random.uuidV7(), 3);
      yield* Effect.forEach([third, first, second], (id) =>
        store.apply(() => [node("steps", id, first, "running")]),
      );
      expect(
        (yield* store.latest({ ability: "steps" }))[0]?.steps.map((s) =>
          String(s.runId),
        ),
      ).toEqual([first, second, third]);

      // An end without a start is ignored; duplicate starts/ends keep the first transition.
      const workId = yield* random.uuidV7();
      const lostId = yield* random.uuidV7();
      yield* store.apply(() => [node("work", lostId, lostId, "succeeded")]);
      expect(yield* store.latest({ ability: "work" })).toEqual([]);
      yield* store.apply(() => [
        node("work", workId, workId, "running"),
        node("work", workId, workId, "running", "2026-02-02T00:00:00.000Z"),
        node("work", workId, workId, "failed"),
      ]);
      yield* store.apply(() => [
        node("work", workId, workId, "running"),
        node("work", workId, workId, "succeeded"),
      ]);
      expect(yield* store.latest({ ability: "work" })).toMatchObject([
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
    }).pipe(
      Effect.provide([memoryRunsLayer(1_000_000), SecureRandom.layerWebCrypto]),
    ),
  ));
