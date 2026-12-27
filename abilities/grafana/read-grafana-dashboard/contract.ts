import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed } from "suco/http";
import { GRAFANA_SECRETS } from "../_grafana/index.ts";

const { Boolean, Int, JsonObject, NonEmptyString, String } = Schema;

export class ReadGrafanaDashboard extends Ability("read-grafana-dashboard", {
  description:
    "Read a dashboard of Grafana by its `uid`, with its JSON, `version`, folder, link, and whether it comes from a file.",
  effect: "reads",
  input: { uid: NonEmptyString },
  output: {
    dashboard: JsonObject,
    version: Int,
    folderUid: String,
    url: String,
    provisioned: Boolean.annotate({
      description:
        "True if it comes from a file. Then only the file can change it",
    }),
  },
  errors: [SecretMissing, RequestFailed],
  secrets: GRAFANA_SECRETS,
}) {}
