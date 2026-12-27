import { Effect, Schema } from "effect";
import { KubernetesUncertain } from "../_kubernetes/errors.ts";
import {
  makeRead,
  makeWrite,
  resource,
  unreadable,
} from "../_kubernetes/service.ts";
import { ScaleKubernetesWorkload } from "./contract.ts";

const decode = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      metadata: Schema.Struct({ resourceVersion: Schema.String }),
      spec: Schema.Struct({
        replicas: Schema.Int.pipe(
          Schema.withDecodingDefaultKey(Effect.succeed(1)),
        ),
      }),
    }),
  ),
);

export const ScaleKubernetesWorkloadImplementation =
  ScaleKubernetesWorkload.implement(
    Effect.gen(function* () {
      const read = yield* makeRead;
      const write = yield* makeWrite;

      return Effect.fn(function* ({ kind, name, replicas, ...scope }) {
        const workload = resource(kind, name);
        const look = read(scope)(["get", workload, "-o=json"]).pipe(
          Effect.flatMap(decode),
          Effect.catchTag("SchemaError", unreadable),
        );
        const { metadata, spec } = yield* look;
        if (spec.replicas === replicas) {
          return { replicas, changed: false };
        }
        yield* write(scope)([
          "scale",
          workload,
          `--replicas=${String(replicas)}`,
          `--resource-version=${metadata.resourceVersion}`,
        ]);
        const after = yield* look.pipe(
          Effect.mapError(({ reason }) =>
            KubernetesUncertain.make({
              reason: `The number was changed, but not read back: ${reason}`,
            }),
          ),
        );
        return { replicas: after.spec.replicas, changed: true };
      });
    }),
  );
