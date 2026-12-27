import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { GRAFANA_SECRETS } from "../_grafana/index.ts";

const { Int, NonEmptyString, String } = Schema;

export class SilenceGrafanaAlert extends Ability("silence-grafana-alert", {
  description:
    "Send no messages for alerts of Grafana with exactly these labels, from now on for some minutes, and for 7 days at most. If there is one with these labels that lasts long enough, it changes nothing.",
  effect: "destroys",
  input: {
    labels: Schema.StructWithRest(
      Schema.Struct({ alertname: NonEmptyString }),
      [Schema.Record(String, NonEmptyString)],
    ).annotate({ description: "With more labels, it silences fewer alerts" }),
    durationMinutes: Int.check(
      Schema.isBetween({ minimum: 1, maximum: 10_080 }),
    ),
    comment: NonEmptyString.annotate({ description: "Why" }),
    createdBy: Schema.optionalKey(NonEmptyString),
  },
  output: {
    id: String,
    startsAt: String,
    endsAt: String,
    silencesAlerts: Int.annotate({
      description:
        "How many alerts that fire now have these labels. If it is 0, look if the labels are right",
    }),
    changed: Schema.Boolean,
  },
  errors: [SecretMissing, RequestFailed, RequestUncertain],
  secrets: GRAFANA_SECRETS,
}) {}
