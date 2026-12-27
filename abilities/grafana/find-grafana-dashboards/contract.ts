import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed } from "suco/http";
import { GRAFANA_SECRETS } from "../_grafana/index.ts";

const { NonEmptyString, optionalKey, String } = Schema;

export const Dashboard = Schema.Struct({
  uid: String,
  title: String,
  url: String,
  folderTitle: optionalKey(String),
  tags: Schema.Array(String),
});
export const MOST = 25;

export class FindGrafanaDashboards extends Ability("find-grafana-dashboards", {
  description:
    "Find dashboards in Grafana by the words of their title, by a tag, or all. It finds only those that the token can see.",
  effect: "reads",
  input: {
    query: optionalKey(NonEmptyString),
    tag: optionalKey(NonEmptyString),
  },
  output: {
    dashboards: Schema.Array(Dashboard),
    more: Schema.Boolean.annotate({
      description: `True if there are more than ${MOST.toString()}`,
    }),
  },
  errors: [SecretMissing, RequestFailed],
  secrets: GRAFANA_SECRETS,
}) {}
