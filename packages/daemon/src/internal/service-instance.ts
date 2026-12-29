import { Cause, type Duration, Effect, Exit, Option, Ref, Scope } from "effect";
import { type AnyEventRuntime, EventServiceFailed } from "suco/services";
import type {
  DaemonConfig,
  ServiceInstanceConfig,
  ServiceStatusInfo,
} from "../schemas.ts";
import type { LoadedEventService } from "./dispatch.ts";
import { causeReason, errorReason, serviceKeyOf } from "./generation.ts";

/** Event intake gate for a running or staged service instance. */
export type EmitGate = "staged" | "active" | "closed";

/** Supervised runtime handle for one named service instance. */
export interface LiveService {
  readonly name: string;
  readonly serviceType: string;
  readonly key: string;
  readonly scope: Scope.Closeable;
  readonly gateRef: Ref.Ref<EmitGate>;
  readonly statusRef: Ref.Ref<ServiceStatusInfo>;
}

/** Close a service instance's intake gate and `Scope`, transitioning status to `stopped` unless already `failed`. */
export const closeServiceInstance = Effect.fnUntraced(function* (
  instance: LiveService,
) {
  yield* Ref.set(instance.gateRef, "closed");
  const current = yield* Ref.get(instance.statusRef);
  if (current.state !== "failed" && current.state !== "stopped") {
    yield* Ref.set(instance.statusRef, {
      name: instance.name,
      service: instance.serviceType,
      state: "stopping",
    });
  }
  yield* Scope.close(instance.scope, Exit.void);
  const after = yield* Ref.get(instance.statusRef);
  if (after.state !== "failed") {
    yield* Ref.set(instance.statusRef, {
      name: instance.name,
      service: instance.serviceType,
      state: "stopped",
    });
  }
});

const failInstance = (
  instance: LiveService,
  reason: string,
): Effect.Effect<{
  readonly ok: boolean;
  readonly instance: LiveService;
  readonly reason: string;
}> =>
  Ref.set(instance.gateRef, "closed").pipe(
    Effect.andThen(
      Ref.set(instance.statusRef, {
        name: instance.name,
        service: instance.serviceType,
        state: "failed",
        error: reason,
      }),
    ),
    Effect.andThen(Scope.close(instance.scope, Exit.fail(reason))),
    Effect.as({ ok: false, instance, reason }),
  );

/**
 * Start one service instance inside its own `Scope`.
 * Calls `onCreated` immediately after `Scope` allocation (before `start()` yields)
 * so external rollback handlers can clean up even if interrupted mid-startup.
 */
export const startServiceInstance = Effect.fn(
  "DaemonSupervisor.startServiceInstance",
)(function* (options: {
  readonly name: string;
  readonly entry: ServiceInstanceConfig;
  readonly loaded: LoadedEventService;
  readonly initialGate: EmitGate;
  readonly startTimeout: Duration.Input;
  readonly onCreated?: (instance: LiveService) => Effect.Effect<void>;
  readonly onEvent: (
    instanceName: string,
    eventType: string,
    payload: Parameters<AnyEventRuntime["emit"]>[1],
  ) => Effect.Effect<void>;
}): Effect.fn.Return<{
  readonly ok: boolean;
  readonly instance: LiveService;
  readonly reason?: string;
}> {
  const { name, entry, loaded, initialGate, startTimeout, onCreated, onEvent } =
    options;
  const scope = yield* Scope.make();
  const gateRef = yield* Ref.make<EmitGate>(initialGate);
  const statusRef = yield* Ref.make<ServiceStatusInfo>({
    name,
    service: entry.service,
    state: "starting",
  });

  const markFailed = (reason: string) =>
    Effect.gen(function* () {
      yield* Ref.set(gateRef, "closed");
      yield* Ref.set(statusRef, {
        name,
        service: entry.service,
        state: "failed",
        error: reason,
      });
      yield* Effect.forkDetach(Scope.close(scope, Exit.fail(reason)));
    });

  const runtime: AnyEventRuntime = {
    emit: (eventType, payload) =>
      Ref.get(gateRef).pipe(
        Effect.flatMap((gate) =>
          gate === "active" ? onEvent(name, eventType, payload) : Effect.void,
        ),
      ),
    fail: markFailed,
  };

  const instance: LiveService = {
    name,
    serviceType: entry.service,
    key: yield* serviceKeyOf(entry, loaded.digest),
    scope,
    gateRef,
    statusRef,
  };

  if (onCreated !== undefined) {
    yield* onCreated(instance);
  }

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
                  ? Scope.close(scope, Exit.void).pipe(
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
                    }).pipe(Effect.as({ ok: true, instance })),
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
