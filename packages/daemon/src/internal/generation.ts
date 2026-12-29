import { Cause, Effect, Exit, Option, Scope } from "effect";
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

const loadConfiguredServices = Effect.fnUntraced(function* (
  config: DaemonConfig,
  loader: DaemonServiceLoader["Service"],
): Effect.fn.Return<
  ReadonlyMap<string, LoadedEventService>,
  ReadonlyArray<string>,
  Scope.Scope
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
    const catalogueScope = yield* Scope.make();

    const build = Effect.gen(function* () {
      const loadedServices = yield* loadConfiguredServices(config, loader).pipe(
        Scope.provide(catalogueScope),
      );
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
      const generation: Generation = {
        id: generationId,
        config,
        triggers,
        boundTargets,
        targets,
        closeScope: Scope.close(catalogueScope, Exit.void),
      };
      return { generation, loadedServices };
    });

    return yield* build.pipe(
      Effect.onError(() => Scope.close(catalogueScope, Exit.void)),
    );
  },
);
