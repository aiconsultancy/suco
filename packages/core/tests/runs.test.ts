import { expect, test } from "bun:test";
import { Effect, Fiber, Ref } from "effect";
import { SecureRandom } from "effect/crypto";
import {
  CurrentCaller,
  recordWith,
  rootRunsOf,
  RunId,
  type StoredRun,
  withRunId,
} from "../src/runs/index.ts";

const makeRecorder = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const events = yield* Ref.make<ReadonlyArray<StoredRun>>([]);
  const record = recordWith(random, (run) =>
    Ref.update(events, (list) => [...list, run]),
  );
  return { record, events: Ref.get(events) };
});

test("withRunId assigns the root run ID and keeps child runs on generated IDs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { record, events } = yield* makeRecorder;
      const random = yield* SecureRandom.SecureRandom;
      const rootId = RunId.make(yield* random.uuidV7());
      const ignoredChildId = RunId.make(yield* random.uuidV7());

      yield* record(
        "root",
        record("child", Effect.succeed("ok")).pipe(withRunId(ignoredChildId)),
      ).pipe(
        withRunId(rootId),
        Effect.provideService(CurrentCaller, {
          session: "daemon:tick",
          trace: "event-1",
        }),
      );

      const saved = yield* events;
      const started = saved.filter((entry) => entry.status === "running");
      const finished = saved.filter((entry) => entry.status === "succeeded");
      expect(started).toHaveLength(2);
      expect(finished).toHaveLength(2);

      const [rootRun, childRun] = started;
      expect(rootRun).toMatchObject({
        runId: rootId,
        rootId,
        parentId: null,
        ability: "root",
        session: "daemon:tick",
        trace: "event-1",
      });
      expect(childRun?.runId).not.toBe(rootId);
      expect(childRun?.runId).not.toBe(ignoredChildId);
      expect(childRun).toMatchObject({
        rootId,
        parentId: rootId,
        ability: "child",
        session: "daemon:tick",
        trace: "event-1",
      });

      const grouped = rootRunsOf(
        finished.toSorted((a, b) => a.runId.localeCompare(b.runId)),
      );
      expect(grouped).toHaveLength(1);
      expect(grouped[0]).toMatchObject({
        rootId,
        session: "daemon:tick",
        trace: "event-1",
      });
      expect(grouped[0]?.steps.map((step) => String(step.ability))).toEqual([
        "root",
        "child",
      ]);
      expect(grouped[0]?.steps.map((step) => String(step.runId))).toEqual([
        String(rootId),
        String(childRun?.runId),
      ]);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  ));

test("withRunId records interrupted root runs under the correlated ID", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { record, events } = yield* makeRecorder;
      const rootId = RunId.make("01960000-0000-7000-8000-000000000002");

      const fiber = yield* Effect.forkChild(
        record("long", Effect.never).pipe(
          withRunId(rootId),
          Effect.provideService(CurrentCaller, {
            session: "daemon:cancel-test",
            trace: "event-2",
          }),
        ),
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(fiber);

      const saved = yield* events;
      expect(saved).toHaveLength(2);
      expect(saved[0]).toMatchObject({
        runId: rootId,
        rootId,
        parentId: null,
        status: "running",
        reason: null,
      });
      expect(saved[1]).toMatchObject({
        runId: rootId,
        rootId,
        parentId: null,
        status: "failed",
        reason: "interrupted",
        session: "daemon:cancel-test",
        trace: "event-2",
      });
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  ));

test("withRunId does not replace a generated ID when omitted on another root run", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { record, events } = yield* makeRecorder;
      const explicitId = RunId.make("01960000-0000-7000-8000-000000000003");

      yield* record("first", Effect.void).pipe(withRunId(explicitId));
      yield* record("second", Effect.void);

      const started = (yield* events).filter(
        (entry) => entry.status === "running",
      );
      expect(started[0]?.runId).toBe(explicitId);
      expect(started[1]?.runId).not.toBe(explicitId);
      expect(String(started[1]?.rootId)).toBe(String(started[1]?.runId));
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  ));
