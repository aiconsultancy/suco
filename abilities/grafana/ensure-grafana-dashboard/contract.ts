import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { GRAFANA_SECRETS } from "../_grafana/index.ts";

const { Boolean, Int, Json, NonEmptyString, optionalKey, String } = Schema;

/** Nothing has changed. Read the dashboard that is there first. */
export class DashboardConflict extends Schema.TaggedError<DashboardConflict>()(
  "DashboardConflict",
  {
    provisioned: Boolean.annotate({
      description:
        "True if it comes from a file. Then only the file can change it",
    }),
    reason: String,
  },
) {}

export class EnsureGrafanaDashboard extends Ability(
  "ensure-grafana-dashboard",
  {
    description:
      "Make sure that Grafana has this dashboard. To change one that is already there, read it with `read-grafana-dashboard`, make the change in that one, and give its `version`.",
    effect: "writes",
    input: {
      dashboard: Schema.StructWithRest(
        Schema.Struct({ uid: NonEmptyString, title: NonEmptyString }),
        [Schema.Record(String, Json)],
      ).annotate({ description: "All of it. What is not here goes away" }),
      version: optionalKey(
        Int.annotate({
          description: "Of the dashboard that you read, and that this replaces",
        }),
      ),
      folderUid: optionalKey(
        NonEmptyString.annotate({
          description: "Default: the folder where it is, or none if it is new",
        }),
      ),
      message: optionalKey(
        NonEmptyString.annotate({ description: "For the list of versions" }),
      ),
    },
    output: { uid: String, url: String, version: Int, changed: Boolean },
    errors: [SecretMissing, RequestFailed, RequestUncertain, DashboardConflict],
    secrets: GRAFANA_SECRETS,
  },
) {}
