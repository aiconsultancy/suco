import {
  Cause,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Option,
  Ref,
  Scope,
} from "effect";
import { type AnyEventRuntime, EventServiceFailed } from "suco/services";
import type {
  DaemonConfig,
  ServiceInstanceConfig,
  ServiceStatusInfo,
} from "../schemas.ts";
import type { LoadedEventService } from "./dispatch.ts";
import { causeReason, errorReason, serviceKeyOf } from "./generation.ts";

/** Supervised runtime handle for one named service instance. */
export interface LiveService {
  readonly id: number;
  readonly name: string;
  readonly serviceType: string;
  readonly key: string;
  readonly scope: Scope.Closeable;
  readonly statusRef: Ref.Ref<ServiceStatusInfo>;
  readonly closeWith: (exit: Exit.Exit<void, string>) => Effect.Effect<void>;
  readonly onFailed: Effect.Effect<void>;
  readonly onClosed: Effect.Effect<void>;
}

/** Close a service instance's `Scope` exactly once, awaiting completion on concurrent callers. */
export const closeServiceInstance = (instance: LiveService) =>
  instance.closeWith(Exit.void);

const makeCloseOnce = (options: {
  readonly onCleanupFailure: Effect.Effect<void>;
  readonly name: string;
  readonly serviceType: string;
  readonly scope: Scope.Closeable;
  readonly statusRef: Ref.Ref<ServiceStatusInfo>;
  readonly onClosed: Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const { name, serviceType, scope, statusRef, onClosed } = options;
    const closeRef = yield* Ref.make<
      Option.Option<Deferred.Deferred<void, never>>
    >(Option.none());

    return (exit: Exit.Exit<void, string>): Effect.Effect<void> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const fresh = yield* Deferred.make<void>();
          const started = yield* Ref.modify(
            closeRef,
            (
              current,
            ): readonly [
              {
                readonly isOwner: boolean;
                readonly deferred: Deferred.Deferred<void, never>;
              },
              Option.Option<Deferred.Deferred<void, never>>,
            ] =>
              Option.isSome(current)
                ? [{ isOwner: false, deferred: current.value }, current]
                : [{ isOwner: true, deferred: fresh }, Option.some(fresh)],
          );

          if (started.isOwner) {
            yield* Effect.gen(function* () {
              const current = yield* Ref.get(statusRef);
              if (current.state !== "failed" && current.state !== "stopped") {
                yield* Ref.set(statusRef, {
                  name,
                  service: serviceType,
                  state: "stopping",
                });
              }
              yield* Scope.close(scope, exit).pipe(
                Effect.onError(() => options.onCleanupFailure),
                Effect.ensuring(
                  Ref.get(statusRef).pipe(
                    Effect.flatMap((after) =>
                      after.state === "failed"
                        ? Effect.void
                        : Ref.set(statusRef, {
                            name,
                            service: serviceType,
                            state: "stopped",
                          }),
                    ),
                    Effect.andThen(onClosed),
                    Effect.andThen(
                      Deferred.succeed(started.deferred, undefined),
                    ),
                  ),
                ),
              );
            }).pipe(Effect.forkDetach);
          }

          yield* restore(Deferred.await(started.deferred));
        }),
      );
  });

const failInstance = (
  instance: LiveService,
  reason: string,
): Effect.Effect<{
  readonly ok: boolean;
  readonly instance: LiveService;
  readonly reason: string;
}> =>
  instance.onFailed.pipe(
    Effect.andThen(
      Ref.set(instance.statusRef, {
        name: instance.name,
        service: instance.serviceType,
        state: "failed",
        error: reason,
      }),
    ),
    Effect.andThen(instance.closeWith(Exit.fail(reason))),
    Effect.as({ ok: false, instance, reason }),
  );

/**
 * Start one service instance inside its own `Scope`.
 * Calls `onCreated` immediately after `Scope` allocation (before `start()` yields)
 * so coordinator ownership and rollback handlers track the instance even under interruption.
 */
export const startServiceInstance = Effect.fn(
  "DaemonSupervisor.startServiceInstance",
)(function* (options: {
  readonly id: number;
  readonly name: string;
  readonly entry: ServiceInstanceConfig;
  readonly loaded: LoadedEventService;
  readonly startTimeout: Duration.Input;
  readonly onCreated: (instance: LiveService) => Effect.Effect<void>;
  readonly onStartComplete?: (instance: LiveService) => Effect.Effect<void>;
  readonly onFailed: (instance: LiveService) => Effect.Effect<void>;
  readonly onClosed: (instance: LiveService) => Effect.Effect<void>;
  readonly onCleanupFailure: Effect.Effect<void>;
  readonly onEvent: (
    instance: LiveService,
    eventType: string,
    payload: Parameters<AnyEventRuntime["emit"]>[1],
  ) => Effect.Effect<void>;
}): Effect.fn.Return<{
  readonly ok: boolean;
  readonly instance: LiveService;
  readonly reason?: string;
}> {
  const {
    id,
    name,
    entry,
    loaded,
    startTimeout,
    onCreated,
    onStartComplete,
    onFailed,
    onClosed,
    onEvent,
  } = options;
  const scope = yield* Scope.make();
  const statusRef = yield* Ref.make<ServiceStatusInfo>({
    name,
    service: entry.service,
    state: "starting",
  });
  const key = yield* serviceKeyOf(entry, loaded.digest);

  const closeWith = yield* makeCloseOnce({
    onCleanupFailure: options.onCleanupFailure,
    name,
    serviceType: entry.service,
    scope,
    statusRef,
    onClosed: Effect.suspend(() => onClosed(instance)),
  });

  const instance: LiveService = {
    id,
    name,
    serviceType: entry.service,
    key,
    scope,
    statusRef,
    closeWith,
    onFailed: Effect.suspend(() => onFailed(instance)),
    onClosed: Effect.suspend(() => onClosed(instance)),
  };

  const markFailed = (reason: string) =>
    Effect.gen(function* () {
      yield* instance.onFailed;
      yield* Ref.set(statusRef, {
        name,
        service: entry.service,
        state: "failed",
        error: reason,
      });
      yield* Effect.forkDetach(instance.closeWith(Exit.fail(reason)));
    });

  const runtime: AnyEventRuntime = {
    emit: (eventType, payload) => onEvent(instance, eventType, payload),
    fail: markFailed,
  };

  yield* onCreated(instance);

  return yield* loaded.implementation.start(entry.config ?? {}, runtime).pipe(
    Effect.mapError((error) =>
      EventServiceFailed.make({
        service: entry.service,
        reason: errorReason(error),
      }),
    ),
    Scope.provide(scope),
    Effect.timeoutOption(startTimeout),
    Effect.matchCauseEffect({
      onFailure: (cause) =>
        Cause.hasInterruptsOnly(cause)
          ? closeServiceInstance(instance).pipe(
              Effect.andThen(Effect.interrupt),
            )
          : failInstance(instance, causeReason(cause)),
      onSuccess: (maybeTimed) =>
        Option.isNone(maybeTimed)
          ? failInstance(
              instance,
              `Service "${name}" timed out during startup.`,
            )
          : Ref.get(statusRef).pipe(
              Effect.flatMap((current) =>
                current.state === "failed"
                  ? instance.closeWith(Exit.void).pipe(
                      Effect.as({
                        ok: false,
                        instance,
                        reason:
                          current.error ?? "Service failed during startup.",
                      }),
                    )
                  : Ref.set(statusRef, {
                      name,
                      service: entry.service,
                      state: "ready",
                    }).pipe(
                      Effect.andThen(
                        onStartComplete === undefined
                          ? Effect.void
                          : onStartComplete(instance),
                      ),
                      Effect.as({ ok: true, instance }),
                    ),
              ),
            ),
    }),
  );
});

/** Partition candidate services into unchanged ready instances, instances to stage, and instances to retire. */
export const partitionReloadServices = Effect.fnUntraced(function* (
  nextConfig: DaemonConfig,
  loadedServices: ReadonlyMap<string, LoadedEventService>,
  currentServices: ReadonlyMap<string, LiveService>,
) {
  const unchanged = new Map<string, LiveService>();
  const toStart: Array<{
    readonly name: string;
    readonly entry: ServiceInstanceConfig;
    readonly loaded: LoadedEventService;
  }> = [];

  yield* Effect.forEach(
    Object.entries(nextConfig.services ?? {}),
    Effect.fnUntraced(function* ([name, entry]) {
      const loaded = loadedServices.get(entry.service);
      if (loaded === undefined) {
        return;
      }
      const existing = currentServices.get(name);
      const nextKey = yield* serviceKeyOf(entry, loaded.digest);
      const existingReady =
        existing?.key === nextKey &&
        (yield* Ref.get(existing.statusRef)).state === "ready";
      if (existingReady && existing !== undefined) {
        unchanged.set(name, existing);
      } else {
        toStart.push({ name, entry, loaded });
      }
    }),
    { discard: true },
  );

  const toRetire = Array.from(currentServices.values()).filter(
    (instance) => !unchanged.has(instance.name),
  );
  return { unchanged, toStart, toRetire };
});
