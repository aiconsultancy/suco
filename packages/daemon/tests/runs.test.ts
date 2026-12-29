import { expect, test } from "bun:test";
import { Effect, Option } from "effect";
import { makeRunRegistry } from "../src/internal/runs.ts";

test("shutdown invalidates reservations made before the final run snapshot", () =>
  Effect.gen(function* () {
    const runs = yield* makeRunRegistry;
    const reservation = Option.getOrThrow(
      yield* runs.tryReserve("job", "skip"),
    );
    yield* runs.closeAdmission;
    expect(yield* runs.list).toEqual([]);
    const activated = yield* runs.activate(reservation, {
      generationId: 1,
      fiber: yield* Effect.forkChild(Effect.void),
      info: {
        runId: "late",
        eventId: "tick",
        service: "clock",
        trigger: "job",
        target: "example",
        startedAt: "2026-01-01T00:00:00Z",
      },
    });
    expect(activated).toBe(false);
    expect(yield* runs.list).toEqual([]);
    expect(Option.isNone(yield* runs.tryReserve("job", "skip"))).toBe(true);
  }).pipe(Effect.runPromise));
