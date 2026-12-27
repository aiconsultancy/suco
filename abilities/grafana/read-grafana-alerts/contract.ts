import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed } from "suco/http";
import { GRAFANA_SECRETS, Labels } from "../_grafana/index.ts";

export const MOST = 50;

export class ReadGrafanaAlerts extends Ability("read-grafana-alerts", {
  description:
    "Which alerts fire in Grafana now, and which of them are silenced? Those that are not silenced come first. It has only the alerts of the Alertmanager in Grafana, and not those of another one.",
  effect: "reads",
  input: {},
  output: {
    alerts: Schema.Struct({
      labels: Labels,
      state: Schema.String.annotate({
        description:
          "`active`, or `suppressed` if it fires but nobody gets a message, because it is silenced or another alert hides it",
      }),
      startsAt: Schema.String,
    }).pipe(Schema.Array),
    found: Schema.Int,
    more: Schema.Boolean.annotate({
      description: `True if there are more than ${MOST.toString()}`,
    }),
  },
  errors: [SecretMissing, RequestFailed],
  secrets: GRAFANA_SECRETS,
}) {}
