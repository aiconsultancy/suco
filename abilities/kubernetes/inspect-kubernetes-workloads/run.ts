import { Effect, Schema } from "effect";
import { failed, makeRead } from "../_kubernetes/service.ts";
import { InspectKubernetesWorkloads, WARNINGS, WORKLOADS } from "./contract.ts";

const text = Schema.optionalKey(Schema.String);
const empty = Effect.succeed({});
/** Kubernetes leaves out a 0 and an empty list. */
const count = Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0)));
const listOf = <A, I>(item: Schema.Codec<A, I>) =>
  Schema.Array(item).pipe(Schema.withDecodingDefaultKey(Effect.succeed([])));

const Conditions = listOf(
  Schema.Struct({ type: Schema.String, status: Schema.String, reason: text }),
);
const Containers = listOf(
  Schema.Struct({
    restartCount: count,
    state: Schema.optionalKey(
      Schema.Struct({
        waiting: Schema.optionalKey(Schema.Struct({ reason: text })),
        terminated: Schema.optionalKey(
          Schema.Struct({ exitCode: Schema.Int, reason: text }),
        ),
      }),
    ),
  }),
);
const Pod = Schema.Struct({
  metadata: Schema.Struct({ name: Schema.String, deletionTimestamp: text }),
  status: Schema.Struct({
    phase: Schema.String.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("Unknown")),
    ),
    reason: text,
    conditions: Conditions,
    initContainerStatuses: Containers,
    containerStatuses: Containers,
  }).pipe(Schema.withDecodingDefaultKey(empty)),
});
/** The counts of a DaemonSet have other names. */
const Controller = Schema.Struct({
  metadata: Schema.Struct({ name: Schema.String, generation: count }),
  spec: Schema.Struct({ replicas: Schema.optionalKey(Schema.Int) }),
  status: Schema.Struct({
    conditions: Conditions,
    observedGeneration: count,
    replicas: count,
    readyReplicas: count,
    updatedReplicas: count,
    unavailableReplicas: count,
    desiredNumberScheduled: count,
    currentNumberScheduled: count,
    numberReady: count,
    updatedNumberScheduled: count,
    numberUnavailable: count,
  }).pipe(Schema.withDecodingDefaultKey(empty)),
});
const Event = Schema.Struct({
  involvedObject: Schema.Struct({ kind: text, name: text }).pipe(
    Schema.withDecodingDefaultKey(empty),
  ),
  reason: Schema.String,
});

const reasonIn = (conditions: typeof Conditions.Type) =>
  conditions.find(({ status, reason }) => status === "False" && reason)?.reason;

const podOf = ({
  metadata: { name, deletionTimestamp },
  status,
}: typeof Pod.Type) => {
  const { phase, conditions } = status;
  const containers = [
    ...status.initContainerStatuses,
    ...status.containerStatuses,
  ];
  const isFine =
    phase === "Succeeded" ||
    (phase === "Running" &&
      conditions.some((one) => one.type === "Ready" && one.status === "True"));
  const problems = [
    ...containers.map(({ state }) =>
      state?.terminated?.exitCode
        ? (state.terminated.reason ?? "Error")
        : undefined,
    ),
    ...containers.map(({ state }) => state?.waiting?.reason),
    status.reason,
    reasonIn(conditions),
    phase === "Running" ? "NotReady" : phase,
  ];
  const problem = isFine ? null : (problems.find(Boolean) ?? null);
  return {
    name,
    problem: deletionTimestamp === undefined ? problem : "Terminating",
    restarts: containers.reduce((sum, one) => sum + one.restartCount, 0),
  };
};

/** Nothing if its rollout is complete and all of it is ready. */
const controllerOf = (
  { metadata, spec, status }: typeof Controller.Type,
  daemon = false,
) => {
  const { conditions } = status;
  const desired = daemon ? status.desiredNumberScheduled : (spec.replicas ?? 1);
  const ready = status.readyReplicas + status.numberReady;
  const failure = conditions.find(
    (one) =>
      (one.type === "Progressing" && one.status === "False") ||
      (one.type === "ReplicaFailure" && one.status === "True"),
  );
  const isFine =
    failure === undefined &&
    status.observedGeneration >= metadata.generation &&
    status.unavailableReplicas + status.numberUnavailable === 0 &&
    [
      ready,
      status.updatedReplicas + status.updatedNumberScheduled,
      status.replicas + status.currentNumberScheduled,
    ].every((one) => one === desired);
  const problem =
    failure?.reason ??
    failure?.type ??
    reasonIn(conditions) ??
    "RolloutPending";
  return isFine ? [] : [{ name: metadata.name, desired, ready, problem }];
};

export const InspectKubernetesWorkloadsImplementation =
  InspectKubernetesWorkloads.implement(
    Effect.map(makeRead, (makeAsk) =>
      Effect.fn(function* (scope) {
        const ask = makeAsk(scope);
        const list = <A, I, B>(
          path: string,
          item: Schema.Codec<A, I>,
          summarize: (item: A) => ReadonlyArray<B>,
          limit = WORKLOADS,
        ) => {
          const List = Schema.Struct({
            metadata: Schema.Struct({ continue: text }),
            items: Schema.Array(item),
          });
          return ask(["get", `--raw=${path}`]).pipe(
            Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(List))),
            Effect.catchTag("SchemaError", () =>
              failed("Unexpected kubectl output."),
            ),
            Effect.map(({ metadata, items }) => ({
              page: {
                items: items.slice(0, limit).flatMap((item) => summarize(item)),
                more: Boolean(metadata.continue) || items.length > limit,
              },
              isEmpty: items.length === 0 && !metadata.continue,
            })),
          );
        };
        const core = `/api/v1/namespaces/${scope.namespace}`;
        const apps = `/apis/apps/v1/namespaces/${scope.namespace}`;
        const limit = `limit=${String(WORKLOADS)}`;
        const found = yield* Effect.all(
          {
            pods: list(`${core}/pods?${limit}`, Pod, (one) => [podOf(one)]),
            deployments: list(
              `${apps}/deployments?${limit}`,
              Controller,
              controllerOf,
            ),
            statefulsets: list(
              `${apps}/statefulsets?${limit}`,
              Controller,
              controllerOf,
            ),
            daemonsets: list(`${apps}/daemonsets?${limit}`, Controller, (one) =>
              controllerOf(one, true),
            ),
            warnings: list(
              `${core}/events?limit=${String(WARNINGS)}&fieldSelector=type%3DWarning`,
              Event,
              ({ involvedObject, reason }) => [{ ...involvedObject, reason }],
              WARNINGS,
            ),
          },
          { concurrency: 2 },
        );
        if (Object.values(found).every(({ isEmpty }) => isEmpty)) {
          // A namespace that is not there is also empty. Not everybody can read a namespace.
          yield* ask(["get", `--raw=${core}`]).pipe(
            Effect.catchIf(
              ({ reason }) =>
                /^Error from server \(Forbidden\):/mu.test(reason),
              () => Effect.void,
            ),
          );
        }
        return {
          pods: found.pods.page,
          deployments: found.deployments.page,
          statefulsets: found.statefulsets.page,
          daemonsets: found.daemonsets.page,
          warnings: found.warnings.page,
        };
      }),
    ),
  );
