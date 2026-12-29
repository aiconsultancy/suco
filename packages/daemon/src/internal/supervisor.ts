import {
  DateTime,
  type Duration,
  Effect,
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
  DaemonConfigSource,
  DaemonServiceLoader,
  DaemonTargetResolver,
  dispatchEvent,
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

/** Outcome of `suco daemon restart` hot configuration reload. */
export interface ReloadResult {
  readonly reloaded: true;
  readonly generation: number;
}

/** Outcome of graceful bounded daemon shutdown. */
export interface StopResult {
  readonly stopped: boolean;
  readonly timedOut: boolean;
  readonly pendingRuns: number;
  readonly pendingServices: number;
  readonly reason?: string | undefined;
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
  const stoppingRef = yield* Ref.make(false);
  const stoppedRef = yield* Ref.make(false);
  const reloadLock = yield* Semaphore.make(1);

  const initialConfig = yield* readCandidateConfig(configSource);
  const initialCandidate = yield* prepareCandidate({
    config: initialConfig,
    generationId: 1,
    loader,
    resolver,
  }).pipe(Effect.mapError(toReloadFailed));

  const activeGenerationRef = yield* Ref.make<Generation>(
    initialCandidate.generation,
  );
  const servicesRef = yield* Ref.make<ReadonlyMap<string, LiveService>>(
    new Map(),
  );

  // Atomically lease the currently active non-retired generation so reload cannot close it mid-dispatch.
  const acquireCurrentGeneration: Effect.Effect<Option.Option<Generation>> =
    Effect.gen(function* () {
      while (true) {
        if (yield* Ref.get(stoppingRef)) {
          return Option.none();
        }
        const candidate = yield* Ref.get(activeGenerationRef);
        if (yield* candidate.tryAcquire) {
          return Option.some(candidate);
        }
      }
    });

  const onEvent = (
    serviceInstance: string,
    eventType: string,
    payload: Parameters<AnyEventRuntime["emit"]>[1],
  ) =>
    Effect.acquireUseRelease(
      acquireCurrentGeneration,
      (maybeGen) =>
        Option.isNone(maybeGen)
          ? Effect.void
          : dispatchEvent({
              serviceInstance,
              eventType,
              payload,
              generation: maybeGen.value,
              runs,
            }).pipe(Effect.provideService(SecureRandom.SecureRandom, random)),
      (maybeGen) =>
        Option.isSome(maybeGen) ? maybeGen.value.releaseRun : Effect.void,
    );

  // Start configured services independently; clean up all partial allocations if startup is interrupted.
  const createdInitialRef = yield* Ref.make<ReadonlyArray<LiveService>>([]);
  const startedInitial = yield* Effect.forEach(
    Object.entries(initialConfig.services ?? {}),
    ([name, entry]) => {
      const loaded = initialCandidate.loadedServices.get(entry.service);
      return loaded === undefined
        ? Effect.succeed(Option.none<LiveService>())
        : startServiceInstance({
            name,
            entry,
            loaded,
            initialGate: "active",
            startTimeout,
            onCreated: (instance) =>
              Ref.update(createdInitialRef, (list) => [...list, instance]),
            onEvent,
          }).pipe(Effect.map((result) => Option.some(result.instance)));
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.onError(() =>
      Ref.get(createdInitialRef).pipe(
        Effect.flatMap(closeAllInstances),
        Effect.andThen(initialCandidate.generation.retire),
      ),
    ),
  );
  yield* Ref.set(
    servicesRef,
    new Map(
      startedInitial.flatMap((maybe) =>
        Option.isSome(maybe) ? [[maybe.value.name, maybe.value] as const] : [],
      ),
    ),
  );

  const status: Effect.Effect<DaemonStatusSnapshot> = Effect.gen(function* () {
    const generation = yield* Ref.get(activeGenerationRef);
    const currentServices = Array.from((yield* Ref.get(servicesRef)).values());
    const serviceStatuses = yield* Effect.forEach(currentServices, (instance) =>
      Ref.get(instance.statusRef),
    );
    const activeRuns = yield* runs.list;
    return {
      pid: process.pid,
      startedAt,
      generation: generation.id,
      services: serviceStatuses,
      activeRuns,
    };
  });

  const reloadInner: Effect.Effect<ReloadResult, DaemonReloadFailed> =
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (yield* Ref.get(stoppingRef)) {
          return yield* toReloadFailed(["Daemon is shutting down."]);
        }
        const previousGeneration = yield* Ref.get(activeGenerationRef);
        const nextId = previousGeneration.id + 1;
        const nextConfig = yield* restore(readCandidateConfig(configSource));
        const candidate = yield* restore(
          prepareCandidate({
            config: nextConfig,
            generationId: nextId,
            loader,
            resolver,
          }).pipe(Effect.mapError(toReloadFailed)),
        );

        const stagedRef = yield* Ref.make<ReadonlyArray<LiveService>>([]);
        const committedRef = yield* Ref.make(false);
        const rollbackStaged = Ref.get(committedRef).pipe(
          Effect.flatMap((committed) =>
            committed
              ? Effect.void
              : Ref.get(stagedRef).pipe(
                  Effect.flatMap(closeAllInstances),
                  Effect.andThen(candidate.generation.retire),
                ),
          ),
        );

        const stagedPhase = Effect.gen(function* () {
          const currentServices = yield* Ref.get(servicesRef);
          const { unchanged, toStart, toRetire } =
            yield* partitionReloadServices(
              nextConfig,
              candidate.loadedServices,
              currentServices,
            );
          const stagedResults = yield* Effect.forEach(
            toStart,
            ({ name, entry, loaded }) =>
              startServiceInstance({
                name,
                entry,
                loaded,
                initialGate: "staged",
                startTimeout,
                onCreated: (instance) =>
                  Ref.update(stagedRef, (list) => [...list, instance]),
                onEvent,
              }),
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
          return { unchanged, stagedResults, toRetire };
        });

        const { unchanged, stagedResults, toRetire } = yield* restore(
          stagedPhase,
        ).pipe(Effect.onError(() => rollbackStaged));

        // Atomic, uninterruptible handover: no mixed state or duplicate dispatch across switch.
        const nextServices = new Map(unchanged);
        for (const result of stagedResults) {
          nextServices.set(result.instance.name, result.instance);
        }
        yield* Effect.forEach(
          toRetire,
          (instance) => Ref.set(instance.gateRef, "closed"),
          { discard: true },
        );
        yield* Ref.set(activeGenerationRef, candidate.generation);
        yield* Ref.set(servicesRef, nextServices);
        yield* Effect.forEach(
          stagedResults,
          (result) => Ref.set(result.instance.gateRef, "active"),
          { discard: true },
        );
        yield* Ref.set(committedRef, true);

        yield* closeAllInstances(toRetire);
        yield* previousGeneration.retire;
        return { reloaded: true, generation: nextId };
      }),
    );

  const reload = reloadLock.withPermit(reloadInner);

  const stop: Effect.Effect<StopResult> = Effect.gen(function* () {
    const alreadyStopped = yield* Ref.modify(stoppedRef, (done) => [
      done,
      true,
    ]);
    if (alreadyStopped) {
      return {
        stopped: true,
        timedOut: false,
        pendingRuns: 0,
        pendingServices: 0,
      };
    }
    yield* Ref.set(stoppingRef, true);
    const currentServices = Array.from((yield* Ref.get(servicesRef)).values());
    yield* Effect.forEach(
      currentServices,
      (instance) => Ref.set(instance.gateRef, "closed"),
      { discard: true },
    );

    const runStop = yield* runs.interruptAll(shutdownTimeout);
    const remainingServicesRef = yield* Ref.make(currentServices.length);
    const serviceStop = yield* Effect.forEach(
      currentServices,
      (instance) =>
        closeServiceInstance(instance).pipe(
          Effect.andThen(Ref.update(remainingServicesRef, (n) => n - 1)),
        ),
      { concurrency: "unbounded", discard: true },
    ).pipe(Effect.timeoutOption(shutdownTimeout));

    const generation = yield* Ref.get(activeGenerationRef);
    yield* generation.retire;

    const pendingServices = yield* Ref.get(remainingServicesRef);
    const timedOut = runStop.timedOut || Option.isNone(serviceStop);
    const stopped = runStop.remaining === 0 && pendingServices === 0;
    const reason = stopped
      ? undefined
      : `Shutdown timed out with ${String(runStop.remaining)} active run(s) and ${String(pendingServices)} service(s) remaining.`;

    return {
      stopped,
      timedOut,
      pendingRuns: runStop.remaining,
      pendingServices,
      ...(reason === undefined ? {} : { reason }),
    };
  });

  const supervisor: DaemonSupervisor = {
    status,
    runs: runs.list,
    cancel: runs.cancel,
    reload,
    stop,
  };
  return supervisor;
});
