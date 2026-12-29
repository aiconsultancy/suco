import { Cause, Effect, Exit, Option, Ref, Scope } from "effect";
import type { BoundAbility } from "suco";
import { DaemonReloadFailed } from "../errors.ts";
import type { DaemonConfig, ServiceInstanceConfig } from "../schemas.ts";
import { canonicalJson } from "./config.ts";
import type {
  DaemonConfigSource,
  DaemonServiceLoader,
  DaemonTargetResolver,
  Generation,
  LoadedEventService,
} from "./dispatch.ts";
import { compileTriggers } from "./router.ts";

/** Validated candidate generation paired with its loaded service implementations. */
export interface PreparedCandidate {
  readonly generation: Generation;
  readonly loadedServices: ReadonlyMap<string, LoadedEventService>;
}

/** Deterministic identity key used to detect unchanged service instances across reloads. */
export const serviceKeyOf = Effect.fnUntraced(function* (
  entry: ServiceInstanceConfig,
  digest: string,
) {
  const canonical = yield* canonicalJson(entry.config ?? {}).pipe(Effect.orDie);
  return `${entry.service}\0${digest}\0${canonical}`;
});

/** Extract a concise human-readable reason from an error value. */
export const errorReason = (value: unknown): string => {
  if (
    typeof value === "object" &&
    value !== null &&
    "reason" in value &&
    typeof value.reason === "string"
  ) {
    return value.reason;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "issue" in value &&
    typeof value.issue === "string"
  ) {
    return value.issue;
  }
  if (value instanceof Error) {
    return value.message;
  }
  return String(value);
};

/** Extract a concise reason from an Effect `Cause`. */
export const causeReason = (cause: Cause.Cause<unknown>): string => {
  const err = Cause.findErrorOption(cause);
  return Option.isSome(err) ? errorReason(err.value) : Cause.pretty(cause);
};

/** Build a `DaemonReloadFailed` from zero or more problem messages. */
export const toReloadFailed = (
  problems: ReadonlyArray<string>,
): DaemonReloadFailed => {
  const [first, ...rest] = problems;
  return DaemonReloadFailed.make({
    problems:
      first === undefined ? ["Configuration reload failed."] : [first, ...rest],
  });
};

/** Read and normalize candidate config errors into `DaemonReloadFailed`. */
export const readCandidateConfig = (source: DaemonConfigSource["Service"]) =>
  source.read.pipe(
    Effect.mapError((error) =>
      error._tag === "DaemonConfigInvalid"
        ? toReloadFailed(error.problems)
        : toReloadFailed([error.reason]),
    ),
  );

const distinctProjects = (config: DaemonConfig): ReadonlyArray<string> => [
  ...new Set(
    Object.values(config.triggers ?? {}).flatMap((trigger) =>
      trigger.project === undefined ? [] : [trigger.project],
    ),
  ),
];

const makeRefCountedGeneration = Effect.fnUntraced(function* (options: {
  readonly id: number;
  readonly config: DaemonConfig;
  readonly triggers: Generation["triggers"];
  readonly boundTargets: ReadonlyMap<string, BoundAbility>;
  readonly targets: Generation["targets"];
  readonly catalogueScope: Scope.Closeable;
}): Effect.fn.Return<Generation> {
  const { id, config, triggers, boundTargets, targets, catalogueScope } =
    options;
  const refState = yield* Ref.make({ active: 0, retired: false });

  // Atomic event-entry lease: refuses once retired so `catalogueScope` can never close mid-dispatch.
  const tryAcquire = Ref.modify(refState, (current) =>
    current.retired
      ? ([false, current] as const)
      : ([true, { ...current, active: current.active + 1 }] as const),
  );

  // Called while an event lease is already held to keep `catalogueScope` alive for a forked run.
  const acquireRun = Ref.update(refState, (current) => ({
    ...current,
    active: current.active + 1,
  }));

  const releaseRun = Ref.modify(refState, (current) => {
    const nextActive = Math.max(0, current.active - 1);
    const shouldClose = current.retired && nextActive === 0;
    return [shouldClose, { ...current, active: nextActive }] as const;
  }).pipe(
    Effect.flatMap((shouldClose) =>
      shouldClose ? Scope.close(catalogueScope, Exit.void) : Effect.void,
    ),
  );

  const retire = Ref.modify(refState, (current) => {
    const shouldClose = !current.retired && current.active === 0;
    return [shouldClose, { ...current, retired: true }] as const;
  }).pipe(
    Effect.flatMap((shouldClose) =>
      shouldClose ? Scope.close(catalogueScope, Exit.void) : Effect.void,
    ),
  );

  return {
    id,
    config,
    triggers,
    boundTargets,
    targets,
    tryAcquire,
    acquireRun,
    releaseRun,
    retire,
  };
});

const loadConfiguredServices = Effect.fnUntraced(function* (
  config: DaemonConfig,
  loader: DaemonServiceLoader["Service"],
): Effect.fn.Return<
  ReadonlyMap<string, LoadedEventService>,
  ReadonlyArray<string>
> {
  const uniqueTypes = [
    ...new Set(
      Object.values(config.services ?? {}).map((entry) => entry.service),
    ),
  ];
  const [successes, failures] = yield* Effect.partition(uniqueTypes, (type) =>
    loader.load(type).pipe(
      Effect.map((loaded) => [type, loaded] as const),
      Effect.mapError((error) => `service "${type}": ${error.reason}`),
    ),
  );
  if (failures.length > 0) {
    return yield* Effect.fail(failures);
  }
  return new Map(successes);
});

const resolveGenerationTargets = Effect.fnUntraced(function* (
  config: DaemonConfig,
  targets: Generation["targets"],
): Effect.fn.Return<ReadonlyMap<string, BoundAbility>, ReadonlyArray<string>> {
  const entries = Object.entries(config.triggers ?? {});
  const [resolved, failures] = yield* Effect.partition(
    entries,
    ([name, trigger]) =>
      Effect.gen(function* () {
        if (trigger.project !== undefined) {
          yield* targets.verifyTrust(name, trigger.target, trigger.project);
        }
        const bound = yield* targets.resolve(
          name,
          trigger.target,
          trigger.project,
        );
        return [name, bound] as const;
      }).pipe(Effect.mapError((error) => `trigger "${name}": ${error.reason}`)),
  );
  if (failures.length > 0) {
    return yield* Effect.fail(failures);
  }
  return new Map(resolved);
});

/**
 * Load services, prepare base/project catalogues in a fresh `Scope`, verify trust,
 * and compile all triggers for a candidate generation. Closes the catalogue scope
 * automatically on both failure and fiber interruption.
 */
export const prepareCandidate = Effect.fn("DaemonSupervisor.prepareCandidate")(
  function* (options: {
    readonly config: DaemonConfig;
    readonly generationId: number;
    readonly loader: DaemonServiceLoader["Service"];
    readonly resolver: DaemonTargetResolver["Service"];
  }): Effect.fn.Return<PreparedCandidate, ReadonlyArray<string>> {
    const { config, generationId, loader, resolver } = options;
    const loadedServices = yield* loadConfiguredServices(config, loader);
    const catalogueScope = yield* Scope.make();

    const build = Effect.gen(function* () {
      const targets = yield* resolver.prepare(distinctProjects(config)).pipe(
        Scope.provide(catalogueScope),
        Effect.mapError((error) => [error.reason]),
      );
      const boundTargets = yield* resolveGenerationTargets(config, targets);
      const servicesMap = config.services ?? {};
      const triggers = yield* compileTriggers(
        config,
        (instanceName) => {
          const entry = servicesMap[instanceName];
          return entry === undefined
            ? undefined
            : loadedServices.get(entry.service)?.implementation.contract;
        },
        (trigger) => {
          const entry = Object.entries(config.triggers ?? {}).find(
            ([, item]) => item === trigger,
          );
          return entry === undefined
            ? undefined
            : boundTargets.get(entry[0])?.contract;
        },
      ).pipe(
        Effect.mapError((errors) =>
          errors.flatMap((error) =>
            error.problems.map((p) => `trigger "${error.trigger}": ${p}`),
          ),
        ),
      );
      const generation = yield* makeRefCountedGeneration({
        id: generationId,
        config,
        triggers,
        boundTargets,
        targets,
        catalogueScope,
      });
      return { generation, loadedServices };
    });

    return yield* build.pipe(
      Effect.onError(() => Scope.close(catalogueScope, Exit.void)),
    );
  },
);
