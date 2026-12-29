import {
  Cause,
  Context,
  DateTime,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  type Schema,
  type Scope,
} from "effect";
import { SecureRandom } from "effect/crypto";
import type { BoundAbility } from "suco";
import { Catalogue } from "suco/catalogue";
import { CurrentCaller, RunId, withRunId } from "suco/runs";
import type {
  EventServiceFailed,
  EventServiceImplementation,
} from "suco/services";
import {
  DaemonConfigInvalid,
  DaemonPathInvalid,
  DaemonServiceLoadFailed,
  DaemonTargetUnavailable,
} from "../errors.ts";
import type { ActiveRunInfo, DaemonConfig } from "../schemas.ts";
import { formatOfPath, parseDaemonConfig } from "./config.ts";
import { cronService } from "./cron.ts";
import {
  type CompiledTrigger,
  mapTriggerInput,
  selectTriggers,
} from "./router.ts";
import type { RunRegistry, RunReservation } from "./runs.ts";

/** A loaded event service implementation paired with its reload-diff digest. */
export interface LoadedEventService {
  readonly implementation: EventServiceImplementation<
    EventServiceFailed,
    never
  >;
  readonly digest: string;
}

/** Resolved ability targets and live trust checker owned by one daemon generation's Scope. */
export interface GenerationTargets {
  readonly resolve: (
    trigger: string,
    target: string,
    project?: string,
  ) => Effect.Effect<BoundAbility, DaemonTargetUnavailable>;
  readonly verifyTrust: (
    trigger: string,
    target: string,
    project: string,
  ) => Effect.Effect<void, DaemonTargetUnavailable>;
}

/** Source of parsed daemon configuration, re-read on startup and `suco daemon restart`. */
export class DaemonConfigSource extends Context.Service<
  DaemonConfigSource,
  {
    readonly read: Effect.Effect<
      DaemonConfig,
      DaemonConfigInvalid | DaemonPathInvalid
    >;
  }
>()("suco/packages/daemon/src/internal/dispatch/DaemonConfigSource") {
  /** Read and strictly validate daemon YAML/JSONC from `configPath` on each access. */
  static readonly layerFile = (configPath: string) =>
    Layer.effect(
      DaemonConfigSource,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const read = Effect.gen(function* () {
          const format = yield* formatOfPath(configPath);
          const text = yield* fs.readFileString(configPath).pipe(
            Effect.mapError((error) =>
              DaemonPathInvalid.make({
                path: configPath,
                reason: error.message,
              }),
            ),
          );
          return yield* parseDaemonConfig(text, format);
        });
        return DaemonConfigSource.of({ read });
      }),
    );

  /** Always supply the same pre-validated `DaemonConfig` (useful in tests). */
  static readonly layerStatic = (config: DaemonConfig) =>
    Layer.succeed(
      DaemonConfigSource,
      DaemonConfigSource.of({ read: Effect.succeed(config) }),
    );
}

/** Loader resolving built-in `"cron"` and external event service implementations. */
export class DaemonServiceLoader extends Context.Service<
  DaemonServiceLoader,
  {
    readonly load: (
      serviceType: string,
    ) => Effect.Effect<
      LoadedEventService,
      DaemonServiceLoadFailed,
      Scope.Scope
    >;
  }
>()("suco/packages/daemon/src/internal/dispatch/DaemonServiceLoader") {
  /** Resolve built-in `cron` only; reject unknown service types. */
  static readonly layerBuiltin = Layer.succeed(
    DaemonServiceLoader,
    DaemonServiceLoader.of({
      load: (serviceType) =>
        serviceType === "cron"
          ? Effect.succeed({
              implementation: cronService,
              digest: "builtin:cron",
            })
          : Effect.fail(
              DaemonServiceLoadFailed.make({
                service: serviceType,
                reason: `Unknown service type "${serviceType}".`,
              }),
            ),
    }),
  );

  /** Always reserve `"cron"` for the built-in service and delegate all other names. */
  static readonly layerWithExternal = (
    loadExternal: (
      serviceType: string,
    ) => Effect.Effect<
      LoadedEventService,
      DaemonServiceLoadFailed,
      Scope.Scope
    >,
  ) =>
    Layer.succeed(
      DaemonServiceLoader,
      DaemonServiceLoader.of({
        load: (serviceType) =>
          serviceType === "cron"
            ? Effect.succeed({
                implementation: cronService,
                digest: "builtin:cron",
              })
            : loadExternal(serviceType),
      }),
    );
}

/** Prepares generation-scoped ability catalogues (base + explicit per-project directories). */
export class DaemonTargetResolver extends Context.Service<
  DaemonTargetResolver,
  {
    readonly prepare: (
      projects: ReadonlyArray<string>,
    ) => Effect.Effect<GenerationTargets, DaemonTargetUnavailable, Scope.Scope>;
  }
>()("suco/packages/daemon/src/internal/dispatch/DaemonTargetResolver") {
  /** Resolve targets directly from a single `Catalogue` (rejects project-scoped triggers). */
  static readonly layerFromCatalogue = Layer.effect(
    DaemonTargetResolver,
    Effect.gen(function* () {
      const catalogue = yield* Catalogue;
      return DaemonTargetResolver.of({
        prepare: () =>
          Effect.succeed<GenerationTargets>({
            resolve: (trigger, target, project) =>
              project === undefined
                ? catalogue.get(target).pipe(
                    Effect.mapError((error) =>
                      DaemonTargetUnavailable.make({
                        trigger,
                        target,
                        reason: error.message,
                      }),
                    ),
                  )
                : Effect.fail(
                    DaemonTargetUnavailable.make({
                      trigger,
                      target,
                      project,
                      reason:
                        "Project-scoped target resolution is not configured.",
                    }),
                  ),
            verifyTrust: (trigger, target, project) =>
              Effect.fail(
                DaemonTargetUnavailable.make({
                  trigger,
                  target,
                  project,
                  reason:
                    "Project-scoped trust verification is not configured.",
                }),
              ),
          }),
      });
    }),
  );
}

/** Immutable daemon generation holding compiled triggers, targets, and its catalogue scope closer. */
export interface Generation {
  readonly id: number;
  readonly config: DaemonConfig;
  readonly triggers: ReadonlyArray<CompiledTrigger>;
  readonly boundTargets: ReadonlyMap<string, BoundAbility>;
  readonly targets: GenerationTargets;
  readonly closeScope: Effect.Effect<void>;
}

/** Coordinator callbacks linking run launch to generation leases and shutdown admission. */
export interface DispatchHooks {
  readonly canLaunch: Effect.Effect<boolean>;
  readonly acquireRunLease: Effect.Effect<void>;
  readonly releaseRunLease: Effect.Effect<void>;
}

const checkTriggerGuards = Effect.fnUntraced(function* (
  trigger: CompiledTrigger,
  bound: BoundAbility,
  generation: Generation,
) {
  if (
    bound.contract.effect === "destroys" &&
    trigger.config.allowDestroys !== true
  ) {
    yield* Effect.logWarning(
      `Refusing destructive trigger "${trigger.name}" without allowDestroys: true.`,
    );
    return false;
  }
  if (trigger.config.project !== undefined) {
    const trusted = yield* generation.targets
      .verifyTrust(trigger.name, trigger.config.target, trigger.config.project)
      .pipe(
        Effect.as(true),
        Effect.catchTag("DaemonTargetUnavailable", (error) =>
          Effect.logWarning(
            `Refusing untrusted project trigger "${trigger.name}": ${error.reason}`,
          ).pipe(Effect.as(false)),
        ),
      );
    if (!trusted) {
      return false;
    }
  }
  return true;
});

const launchTriggerRun = Effect.fn("DaemonDispatch.launchTriggerRun")(
  function* (options: {
    readonly trigger: CompiledTrigger;
    readonly bound: BoundAbility;
    readonly mappedInput: Readonly<Record<string, Schema.Json>>;
    readonly eventId: string;
    readonly serviceInstance: string;
    readonly generation: Generation;
    readonly runs: RunRegistry;
    readonly reservation: RunReservation;
    readonly hooks: DispatchHooks;
  }) {
    const random = yield* SecureRandom.SecureRandom;
    const {
      trigger,
      bound,
      mappedInput,
      eventId,
      serviceInstance,
      generation,
      runs,
      reservation,
      hooks,
    } = options;

    // Handshake runs uninterruptibly so shutdown gate, run lease, and fiber registration stay balanced.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        if (!(yield* hooks.canLaunch)) {
          return;
        }
        const runId = RunId.make(yield* random.uuidV7().pipe(Effect.orDie));
        const startedAt = DateTime.formatIso(yield* DateTime.now);
        yield* hooks.acquireRunLease;
        const startGate = yield* Deferred.make<boolean>();
        const cleanup = hooks.releaseRunLease.pipe(
          Effect.ensuring(runs.complete(runId)),
        );

        const runWork = Deferred.await(startGate).pipe(
          Effect.flatMap((accepted) =>
            !accepted
              ? Effect.void
              : bound.invoke(mappedInput).pipe(
                  Effect.provideService(CurrentCaller, {
                    session: `daemon:${trigger.name}`,
                    trace: eventId,
                  }),
                  withRunId(runId),
                  Effect.catchTags({
                    InvalidAbilityInput: (error) =>
                      Effect.logWarning(
                        `Trigger "${trigger.name}" rejected by target input schema: ${error.issue}`,
                      ),
                    AbilityFailed: (error) =>
                      Effect.logWarning(
                        `Trigger "${trigger.name}" run ${runId} failed: ${String(error.ability)}`,
                      ),
                  }),
                  Effect.catchCauseIf(
                    (cause) => !Cause.hasInterruptsOnly(cause),
                    (cause) =>
                      Effect.logError(
                        `Trigger "${trigger.name}" run ${runId} died: ${Cause.pretty(cause)}`,
                      ),
                  ),
                ),
          ),
          Effect.asVoid,
          Effect.ensuring(cleanup),
        );

        // Install cleanup before cancellation can see this fiber.
        const fiber = yield* Effect.forkDetach(runWork, {
          startImmediately: true,
        });
        const info: ActiveRunInfo = {
          runId,
          eventId,
          service: serviceInstance,
          trigger: trigger.name,
          target: bound.contract.name,
          startedAt,
        };
        const accepted = yield* runs.activate(reservation, {
          info,
          fiber,
          generationId: generation.id,
        });
        yield* Deferred.succeed(startGate, accepted);
      }),
    );
  },
);

const dispatchSingleTrigger = Effect.fnUntraced(function* (options: {
  readonly trigger: CompiledTrigger;
  readonly payload: Schema.Json;
  readonly eventId: string;
  readonly serviceInstance: string;
  readonly generation: Generation;
  readonly runs: RunRegistry;
  readonly hooks: DispatchHooks;
}) {
  const {
    trigger,
    payload,
    eventId,
    serviceInstance,
    generation,
    runs,
    hooks,
  } = options;
  const bound = generation.boundTargets.get(trigger.name);
  if (bound === undefined) {
    yield* Effect.logWarning(
      `Trigger "${trigger.name}" has no bound target in generation ${String(generation.id)}.`,
    );
    return;
  }

  const overlap = trigger.config.overlap ?? "skip";
  yield* Effect.acquireUseRelease(
    runs.tryReserve(trigger.name, overlap),
    (maybeReservation) =>
      Effect.gen(function* () {
        if (Option.isNone(maybeReservation)) {
          yield* Effect.logDebug(
            `Skipping overlapping trigger "${trigger.name}" because a run is already active.`,
          );
          return;
        }
        const admitted = yield* checkTriggerGuards(trigger, bound, generation);
        if (!admitted) {
          return;
        }
        const mapped = yield* mapTriggerInput(
          trigger.name,
          trigger.config,
          payload,
        ).pipe(
          Effect.asSome,
          Effect.catchTag("DaemonRouteInvalid", (error) =>
            Effect.logWarning(
              `Trigger "${trigger.name}" mapping failed: ${error.problems.join("; ")}`,
            ).pipe(Effect.as(Option.none())),
          ),
        );
        if (Option.isNone(mapped)) {
          return;
        }
        yield* launchTriggerRun({
          trigger,
          bound,
          mappedInput: mapped.value,
          eventId,
          serviceInstance,
          generation,
          runs,
          reservation: maybeReservation.value,
          hooks,
        });
      }),
    (maybeReservation) =>
      Option.isSome(maybeReservation)
        ? runs.releaseReservation(maybeReservation.value)
        : Effect.void,
  );
});

/** Route one live event across all matching triggers in `generation` independently. */
export const dispatchEvent = Effect.fn("DaemonDispatch.dispatchEvent")(
  function* (options: {
    readonly serviceInstance: string;
    readonly eventType: string;
    readonly payload: Schema.Json;
    readonly generation: Generation;
    readonly runs: RunRegistry;
    readonly hooks: DispatchHooks;
  }) {
    const { serviceInstance, eventType, payload, generation, runs, hooks } =
      options;
    const matched = selectTriggers(
      generation.triggers,
      serviceInstance,
      eventType,
      payload,
    );
    if (matched.length === 0) {
      return;
    }
    const random = yield* SecureRandom.SecureRandom;
    const eventId = yield* random.uuidV7().pipe(Effect.orDie);
    yield* Effect.forEach(
      matched,
      (trigger) =>
        dispatchSingleTrigger({
          trigger,
          payload,
          eventId,
          serviceInstance,
          generation,
          runs,
          hooks,
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logError(
                `Trigger "${trigger.name}" dispatch failed: ${Cause.pretty(cause)}`,
              ),
          ),
        ),
      { discard: true },
    );
  },
);
