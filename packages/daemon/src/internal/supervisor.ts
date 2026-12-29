import {
  Cause,
  DateTime,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Ref,
  Semaphore,
} from "effect";
import { SecureRandom } from "effect/crypto";
import type { AnyEventRuntime } from "suco/services";
import type { DaemonReloadFailed } from "../errors.ts";
import type {
  ActiveRunInfo,
  CancelResult,
  ServiceStatusInfo,
} from "../schemas.ts";
import {
  type HandoverOutcome,
  makeCoordinator,
  type ReloadResult,
  type StagedEntry,
  type StopResult,
} from "./coordinator.ts";
import {
  DaemonConfigSource,
  DaemonServiceLoader,
  DaemonTargetResolver,
  dispatchEvent,
  type DispatchHooks,
  type Generation,
} from "./dispatch.ts";
import {
  prepareCandidate,
  readCandidateConfig,
  toReloadFailed,
} from "./generation.ts";
import { makeRunRegistry, type RunRegistry } from "./runs.ts";
import {
  closeServiceInstance,
  type LiveService,
  partitionReloadServices,
  startServiceInstance,
} from "./service-instance.ts";
import { makeStopOperation } from "./shutdown.ts";

export type { ReloadResult, StopResult } from "./coordinator.ts";

const DEFAULT_SERVICE_START_TIMEOUT: Duration.Input = "10 seconds";
const DEFAULT_SHUTDOWN_TIMEOUT: Duration.Input = "10 seconds";

/** Configuration options for creating a `DaemonSupervisor`. */
export interface DaemonSupervisorOptions {
  readonly serviceStartTimeout?: Duration.Input | undefined;
  readonly shutdownTimeout?: Duration.Input | undefined;
}

/** Snapshot of daemon runtime state returned by `status`. */
export interface DaemonStatusSnapshot {
  readonly pid: number;
  readonly startedAt: string;
  readonly generation: number;
  readonly services: ReadonlyArray<ServiceStatusInfo>;
  readonly activeRuns: ReadonlyArray<ActiveRunInfo>;
}

/** Live daemon supervisor handle exposed by `DaemonRuntime`. */
export interface DaemonSupervisor {
  readonly status: Effect.Effect<DaemonStatusSnapshot>;
  readonly runs: Effect.Effect<ReadonlyArray<ActiveRunInfo>>;
  readonly cancel: (runId: string) => Effect.Effect<CancelResult>;
  readonly reload: Effect.Effect<ReloadResult, DaemonReloadFailed>;
  readonly stop: Effect.Effect<StopResult>;
}

const closeAllInstances = (instances: ReadonlyArray<LiveService>) =>
  Effect.forEach(instances, closeServiceInstance, {
    concurrency: "unbounded",
    discard: true,
  });

/**
 * Create and start a live `DaemonSupervisor` managing service instances,
 * event routing, active runs, hot reload, and graceful shutdown.
 */
export const makeDaemonSupervisor = Effect.fn(
  "DaemonSupervisor.makeDaemonSupervisor",
)(function* (options: DaemonSupervisorOptions = {}) {
  const startTimeout =
    options.serviceStartTimeout ?? DEFAULT_SERVICE_START_TIMEOUT;
  const shutdownTimeout = options.shutdownTimeout ?? DEFAULT_SHUTDOWN_TIMEOUT;

  const configSource = yield* DaemonConfigSource;
  const loader = yield* DaemonServiceLoader;
  const resolver = yield* DaemonTargetResolver;
  const random = yield* SecureRandom.SecureRandom;
  const runs: RunRegistry = yield* makeRunRegistry;

  const startedAt = DateTime.formatIso(yield* DateTime.now);
  const reloadLock = yield* Semaphore.make(1);

  const initialConfig = yield* readCandidateConfig(configSource);
  const initialCandidate = yield* prepareCandidate({
    config: initialConfig,
    generationId: 1,
    loader,
    resolver,
  }).pipe(Effect.mapError(toReloadFailed));

  const coordinator = yield* makeCoordinator(initialCandidate.generation);

  const hooksFor = (generationId: number): DispatchHooks => ({
    canLaunch: coordinator.canLaunchRun,
    acquireRunLease: coordinator.acquireRunLease(generationId),
    releaseRunLease: coordinator.releaseRunLease(generationId),
  });

  const runAdmittedDispatch = (
    generation: Generation,
    serviceInstance: string,
    eventType: string,
    payload: Parameters<AnyEventRuntime["emit"]>[1],
  ): Effect.Effect<void> =>
    dispatchEvent({
      serviceInstance,
      eventType,
      payload,
      generation,
      runs,
      hooks: hooksFor(generation.id),
    }).pipe(
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.ensuring(coordinator.finishDispatch(generation.id)),
    );

  const flushStagedEvents = (
    generation: Generation,
    events: ReadonlyArray<StagedEntry>,
  ): Effect.Effect<void> =>
    Effect.forEach(
      events,
      (entry) =>
        runAdmittedDispatch(
          generation,
          entry.instance.name,
          entry.eventType,
          entry.payload,
        ).pipe(
          Effect.ensuring(
            Deferred.succeed(entry.done, undefined).pipe(Effect.asVoid),
          ),
        ),
      { discard: true },
    );

  const onEvent = (
    instance: LiveService,
    eventType: string,
    payload: Parameters<AnyEventRuntime["emit"]>[1],
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<void>();
      // Admit and fork detached uninterruptibly so accepted dispatches survive service retirement.
      const decision = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const admitted = yield* coordinator.admitEvent(
            instance,
            eventType,
            payload,
            done,
          );
          if (admitted.kind !== "admitted") {
            return admitted;
          }
          const dispatchFiber = yield* Effect.forkDetach(
            runAdmittedDispatch(
              admitted.generation,
              instance.name,
              eventType,
              payload,
            ),
          );
          return { kind: "launched" as const, dispatchFiber };
        }),
      );
      if (decision.kind === "closed") {
        return;
      }
      if (decision.kind === "rejected") {
        return yield* Effect.interrupt;
      }
      if (decision.kind === "launched") {
        yield* Fiber.await(decision.dispatchFiber);
        return;
      }
      const outcome = yield* Deferred.await(decision.handover);
      if (outcome === "aborted") {
        return yield* Effect.interrupt;
      }
      yield* Deferred.await(decision.done);
    });

  // Start initial services independently; clean up all partial allocations if startup is interrupted.
  const createdInitialRef = yield* Ref.make<ReadonlyArray<LiveService>>([]);
  yield* Effect.forEach(
    Object.entries(initialConfig.services ?? {}),
    ([name, entry]) => {
      const loaded = initialCandidate.loadedServices.get(entry.service);
      if (loaded === undefined) {
        return Effect.void;
      }
      return coordinator.nextInstanceId.pipe(
        Effect.flatMap((id) =>
          startServiceInstance({
            id,
            name,
            entry,
            loaded,
            startTimeout,
            onCreated: (instance) =>
              coordinator
                .registerInitialService(instance)
                .pipe(
                  Effect.andThen(
                    Ref.update(createdInitialRef, (list) => [
                      ...list,
                      instance,
                    ]),
                  ),
                ),
            onFailed: (instance) => coordinator.markServiceFailed(instance.id),
            onClosed: (instance) => coordinator.markServiceClosed(instance.id),
            onCleanupFailure: coordinator.markCleanupFailed,
            onEvent,
          }),
        ),
      );
    },
    { concurrency: "unbounded", discard: true },
  ).pipe(
    Effect.onError(() =>
      Ref.get(createdInitialRef).pipe(
        Effect.flatMap(closeAllInstances),
        Effect.andThen(initialCandidate.generation.closeScope),
      ),
    ),
  );

  const status: Effect.Effect<DaemonStatusSnapshot> = Effect.gen(function* () {
    const meta = yield* coordinator.statusMeta;
    const serviceStatuses = yield* Effect.forEach(meta.services, (instance) =>
      Ref.get(instance.statusRef),
    );
    const activeRuns = yield* runs.list;
    return {
      pid: process.pid,
      startedAt,
      generation: meta.generationId,
      services: serviceStatuses,
      activeRuns,
    };
  });

  const reloadInner: Effect.Effect<ReloadResult, DaemonReloadFailed> =
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const nextId = yield* coordinator.nextGenerationId;
        const nextConfig = yield* restore(readCandidateConfig(configSource));
        const candidate = yield* restore(
          prepareCandidate({
            config: nextConfig,
            generationId: nextId,
            loader,
            resolver,
          }).pipe(Effect.mapError(toReloadFailed)),
        );

        const handover = yield* Deferred.make<HandoverOutcome>();
        const stagedRef = yield* Ref.make<ReadonlyArray<LiveService>>([]);
        const committedRef = yield* Ref.make(false);

        const rollbackStaged = Ref.get(committedRef).pipe(
          Effect.flatMap((committed) =>
            committed
              ? Effect.void
              : Ref.get(stagedRef).pipe(
                  Effect.flatMap((instances) =>
                    coordinator
                      .abortStaged(new Set(instances.map((i) => i.id)))
                      .pipe(
                        Effect.andThen(Deferred.succeed(handover, "aborted")),
                        Effect.andThen(closeAllInstances(instances)),
                        Effect.andThen(candidate.generation.closeScope),
                      ),
                  ),
                ),
          ),
        );

        const stagedPhase = Effect.gen(function* () {
          const currentServices = yield* coordinator.currentServicesMap;
          const { unchanged, toStart, toRetire } =
            yield* partitionReloadServices(
              nextConfig,
              candidate.loadedServices,
              currentServices,
            );
          const stagedResults = yield* Effect.forEach(
            toStart,
            ({ name, entry, loaded }) =>
              coordinator.nextInstanceId.pipe(
                Effect.flatMap((id) =>
                  startServiceInstance({
                    id,
                    name,
                    entry,
                    loaded,
                    startTimeout,
                    onCreated: (instance) =>
                      coordinator
                        .registerStagedService(instance, handover)
                        .pipe(
                          Effect.andThen(
                            Ref.update(stagedRef, (list) => [
                              ...list,
                              instance,
                            ]),
                          ),
                        ),
                    onStartComplete: (instance) =>
                      coordinator.markStagedStartDone(instance.id),
                    onFailed: (instance) =>
                      coordinator.markServiceFailed(instance.id),
                    onClosed: (instance) =>
                      coordinator.markServiceClosed(instance.id),
                    onCleanupFailure: coordinator.markCleanupFailed,
                    onEvent,
                  }),
                ),
              ),
            { concurrency: "unbounded" },
          );
          const failures = stagedResults.filter((result) => !result.ok);
          if (failures.length > 0) {
            return yield* toReloadFailed(
              failures.map(
                (f) =>
                  `service "${f.instance.name}": ${f.reason ?? "failed to start"}`,
              ),
            );
          }
          return {
            unchanged,
            stagedInstances: stagedResults.map((result) => result.instance),
            toRetire,
          };
        });

        const { unchanged, stagedInstances, toRetire } = yield* restore(
          stagedPhase,
        ).pipe(Effect.onError(() => rollbackStaged));

        const commit = yield* coordinator.commitReload({
          candidate: candidate.generation,
          unchanged,
          stagedInstances,
        });
        if (!commit.committed) {
          yield* rollbackStaged;
          return yield* toReloadFailed([commit.reason]);
        }

        yield* Ref.set(committedRef, true);
        yield* Deferred.succeed(handover, "committed");

        const flushFiber = yield* Effect.forkDetach(
          flushStagedEvents(candidate.generation, commit.eventsToFlush),
        );
        const retireCloseFibers = yield* Effect.forEach(toRetire, (instance) =>
          Effect.forkDetach(closeServiceInstance(instance)),
        );
        if (Option.isSome(commit.oldGenToClose)) {
          yield* Effect.forkDetach(commit.oldGenToClose.value.closeScope);
        }

        yield* restore(
          Effect.all(
            [
              Fiber.await(flushFiber),
              Effect.forEach(retireCloseFibers, Fiber.await, {
                concurrency: "unbounded",
                discard: true,
              }),
            ],
            { concurrency: "unbounded", discard: true },
          ),
        );
        return { reloaded: true, generation: nextId };
      }),
    );

  const reload: Effect.Effect<ReloadResult, DaemonReloadFailed> =
    reloadLock.withPermit(
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const startGate = yield* Deferred.make<void>();
          const fiber = yield* startGate.pipe(
            Deferred.await,
            Effect.andThen(reloadInner),
            Effect.forkDetach,
          );
          const registered = yield* coordinator.beginReload(fiber);
          if (!registered) {
            yield* Fiber.interrupt(fiber);
            return yield* toReloadFailed(["Daemon is shutting down."]);
          }
          yield* Deferred.succeed(startGate, undefined);
          const exit = yield* restore(Fiber.await(fiber)).pipe(
            Effect.onInterrupt(() => Fiber.interrupt(fiber)),
            Effect.ensuring(coordinator.endReload(fiber)),
          );
          if (Exit.isSuccess(exit)) {
            return exit.value;
          }
          if (Cause.hasInterruptsOnly(exit.cause)) {
            return yield* toReloadFailed(["Reload was interrupted."]);
          }
          return yield* Effect.failCause(exit.cause);
        }),
      ),
    );

  const stop = makeStopOperation({ coordinator, runs, shutdownTimeout });

  const supervisor: DaemonSupervisor = {
    status,
    runs: runs.list,
    cancel: runs.cancel,
    reload,
    stop,
  };
  return supervisor;
});
