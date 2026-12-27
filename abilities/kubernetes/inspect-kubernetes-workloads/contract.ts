import { Schema } from "effect";
import { Ability } from "suco";
import { KubernetesFailed } from "../_kubernetes/errors.ts";
import { SCOPE } from "../_kubernetes/schemas.ts";

const { Int, String } = Schema;
const page = <S extends Schema.Top>(item: S) =>
  Schema.Struct({ items: Schema.Array(item), more: Schema.Boolean });
const Controllers = page(
  Schema.Struct({
    name: String,
    problem: String,
    desired: Int,
    ready: Int,
  }),
);

/** Of each kind. */
export const WORKLOADS = 40;
export const WARNINGS = 15;

export class InspectKubernetesWorkloads extends Ability(
  "inspect-kubernetes-workloads",
  {
    description: `Check Pods and find Deployments, StatefulSets and DaemonSets that are not ready. Checks the first ${WORKLOADS} of each kind and returns up to ${WARNINGS} warnings. Event messages can contain secrets, so only reasons and object names are returned.`,
    effect: "reads",
    input: SCOPE,
    output: {
      pods: page(
        Schema.Struct({
          name: String,
          problem: Schema.NullOr(String),
          restarts: Int,
        }),
      ),
      deployments: Controllers,
      statefulsets: Controllers,
      daemonsets: Controllers,
      warnings: page(
        Schema.Struct({
          kind: Schema.optionalKey(String),
          name: Schema.optionalKey(String),
          reason: String,
        }),
      ),
    },
    errors: [KubernetesFailed],
  },
) {}
