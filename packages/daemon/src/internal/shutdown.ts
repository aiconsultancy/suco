import { Cause, Deferred, Duration, Effect, Fiber, Option } from "effect";
import type { DaemonReloadFailed } from "../errors.ts";
import type { Coordinator, ReloadResult, StopResult } from "./coordinator.ts";
import type { RunRegistry } from "./runs.ts";
import { closeServiceInstance } from "./service-instance.ts";

const COMPLETE_STOP: StopResult = {
  stopped: true,
  timedOut: false,
  pendingRuns: 0,
  pendingServices: 0,
};

const FAILED_STOP: StopResult = {
  stopped: false,
  timedOut: false,
  pendingRuns: 0,
  pendingServices: 0,
  reason: "Daemon shutdown failed during cleanup.",
};

const terminalStopResult = (cleanupFailed: boolean): StopResult =>
  cleanupFailed ? FAILED_STOP : COMPLETE_STOP;

const shutdownReason = (options: {
  readonly pendingRuns: number;
  readonly pendingServices: number;
  readonly pendingGenerations: number;
  readonly reloadPending: boolean;
}): string => {
  const parts = [
    `${String(options.pendingRuns)} active run(s)`,
    `${String(options.pendingServices)} service(s)`,
    ...(options.pendingGenerations > 0
      ? [`${String(options.pendingGenerations)} generation(s)`]
      : []),
    ...(options.reloadPending ? ["an in-flight reload"] : []),
  ];
  return `Shutdown timed out with ${parts.join(", ")} remaining.`;
};

/**
 * Create the shutdown operation for `DaemonSupervisor`.
 * Runs one detached cleanup fiber to actual completion (including all generation scope closes),
 * persists cleanup defects so `stop` never falsely reports success, bounds waiting per stop
 * attempt via `shutdownTimeout`, shares timed-out results across concurrent callers, and allows
 * a later `stop` to succeed once cleanup actually completes.
 */
export const makeStopOperation = (options: {
  readonly coordinator: Coordinator;
  readonly runs: RunRegistry;
  readonly shutdownTimeout: Duration.Input;
}): Effect.Effect<StopResult> => {
  const { coordinator, runs, shutdownTimeout } = options;

  const closeOpenDetached = coordinator.openServicesList.pipe(
    Effect.flatMap((instances) =>
      Effect.forEach(
        instances,
        (instance) => closeServiceInstance(instance).pipe(Effect.forkDetach),
        { discard: true },
      ),
    ),
  );

  const runCleanup = Effect.fn("DaemonSupervisor.runCleanup")(function* (
    reloadFiber: Option.Option<Fiber.Fiber<ReloadResult, DaemonReloadFailed>>,
  ): Effect.fn.Return<void> {
    if (Option.isSome(reloadFiber)) {
      yield* reloadFiber.value.pipe(Fiber.interrupt, Effect.forkDetach);
    }
    yield* runs.interruptActiveDetached;
    yield* closeOpenDetached;

    yield* Effect.all(
      [
        Option.isSome(reloadFiber)
          ? Fiber.await(reloadFiber.value).pipe(Effect.asVoid)
          : Effect.void,
        coordinator.awaitDispatchesDrained,
      ],
      { concurrency: "unbounded", discard: true },
    );

    // Catch any runs activated or services committed right before admission closed.
    yield* runs.interruptActiveDetached;
    yield* closeOpenDetached;

    const genToClose = yield* coordinator.retireActiveGeneration;
    if (Option.isSome(genToClose)) {
      yield* Effect.forkDetach(genToClose.value.closeScope);
    }

    yield* Effect.all(
      [
        runs.awaitAllActive,
        coordinator.awaitOpenServicesDrained,
        coordinator.awaitOpenGenerationsDrained,
      ],
      { concurrency: "unbounded", discard: true },
    );

    yield* coordinator.markStopped;
  });

  const buildWaitResult = (completed: boolean) =>
    Effect.gen(function* () {
      const snap = yield* coordinator.stopSnapshot;
      if (completed || snap.cleanupCompleted) {
        return terminalStopResult(snap.cleanupFailed);
      }
      const activeRuns = yield* runs.activeCount;
      const pendingRuns = activeRuns + snap.activeDispatches;
      const pendingServices = snap.pendingServices;
      return {
        stopped: false,
        timedOut: true,
        pendingRuns,
        pendingServices,
        reason: shutdownReason({
          pendingRuns,
          pendingServices,
          pendingGenerations: snap.pendingGenerations,
          reloadPending: snap.reloadPending,
        }),
      };
    });

  const runStopWait = Effect.fn("DaemonSupervisor.runStopWait")(function* (
    cleanupDone: Deferred.Deferred<void, never>,
    waitDeferred: Deferred.Deferred<StopResult, never>,
  ): Effect.fn.Return<void> {
    const totalMs = Duration.toMillis(
      Duration.fromInputUnsafe(shutdownTimeout),
    );
    const completed =
      totalMs <= 0
        ? yield* Deferred.isDone(cleanupDone)
        : Option.isSome(
            yield* Deferred.await(cleanupDone).pipe(
              Effect.timeoutOption(totalMs),
            ),
          );

    const result: StopResult = yield* buildWaitResult(completed);
    yield* coordinator.finishStopWait(waitDeferred);
    yield* Deferred.succeed(waitDeferred, result);
  });

  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const freshCleanupDone = yield* Deferred.make<void>();
      const freshWaitDeferred = yield* Deferred.make<StopResult>();
      const started = yield* coordinator.beginStop(
        freshCleanupDone,
        freshWaitDeferred,
      );
      if (started.kind === "already_stopped") {
        return terminalStopResult(started.cleanupFailed);
      }
      if (started.kind === "join_wait") {
        return yield* restore(Deferred.await(started.deferred));
      }
      if (started.isCleanupOwner) {
        yield* runs.closeAdmission;
        yield* runCleanup(started.reloadFiber).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logError(
                `Daemon cleanup failed: ${Cause.pretty(cause)}`,
              ).pipe(
                Effect.andThen(coordinator.markCleanupFailed),
                Effect.andThen(coordinator.markStopped),
              ),
          ),
          Effect.ensuring(
            Deferred.succeed(started.cleanupDone, undefined).pipe(
              Effect.asVoid,
            ),
          ),
          Effect.forkDetach,
        );
      }
      yield* runStopWait(started.cleanupDone, started.waitDeferred).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logError(
              `Daemon stop waiter failed: ${Cause.pretty(cause)}`,
            ).pipe(
              Effect.andThen(coordinator.markCleanupFailed),
              Effect.andThen(coordinator.finishStopWait(started.waitDeferred)),
              Effect.andThen(
                Deferred.succeed(started.waitDeferred, FAILED_STOP),
              ),
            ),
        ),
        Effect.forkDetach,
      );
      return yield* restore(Deferred.await(started.waitDeferred));
    }),
  );
};
