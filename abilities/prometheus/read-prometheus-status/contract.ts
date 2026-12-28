import { Schema } from "effect";
import { Ability } from "suco";
import { Labels, PROMETHEUS, Warnings } from "../_prometheus/index.ts";

const { Int, optionalKey, String, Struct } = Schema;
const first50 = <S extends Schema.Top>(item: S) =>
  Struct({ first: Schema.Array(item), found: Int, more: Schema.Boolean });

/** It has the names of Prometheus. */
export const Alert = Struct({
  state: String,
  labels: Labels,
  activeAt: optionalKey(String),
});
const NamedAlert = Struct({
  name: String,
  summary: String.annotate({
    description:
      "What the rule says about it, or its labels if it says nothing",
  }),
  ...Alert.fields,
});

export class ReadPrometheusStatus extends Ability("read-prometheus-status", {
  description:
    "Which targets of Prometheus are down and why, which alerts are firing or pending, and which rules does it fail to calculate? Gives at most the first 50 of each. Suco hides the passwords, tokens and keys that it finds in `lastError`, but a secret can still be there.",
  effect: "reads",
  input: {},
  output: {
    targetsUp: Int,
    targetsNotUp: first50(
      Struct({
        job: String,
        instance: String,
        health: String,
        lastError: String,
      }),
    ),
    alerts: first50(NamedAlert),
    alertRules: Int.annotate({
      description: "How many there are. If it is 0, there can be no alert",
    }),
    brokenRules: first50(
      Struct({ name: String, type: String, health: String, lastError: String }),
    ).annotate({
      description:
        "An `alerting` rule that is broken does not fire. A `recording` rule can be what an alert needs. So nobody knows if all is well there",
    }),
    warnings: Warnings,
  },
  ...PROMETHEUS,
}) {}
