import { Schema } from "effect";
import { Ability, SecretMissing } from "../../ability/index.ts";
import {
  LINEAR_SECRETS,
  LinearAccessDenied,
  LinearIssue,
  LinearRequestFailed,
  LinearTeamNotFound,
} from "../../linear/index.ts";

export class CreateLinearIssue extends Ability("create-linear-issue", {
  description:
    "Create an issue in a Linear team. `team` is the key in its issue numbers, such as ENG. `description` is Markdown. After `LinearRequestFailed` the issue can exist, so do not repeat the call: use `ensure-linear-issue`.",
  effect: "writes",
  input: {
    team: Schema.NonEmptyString,
    title: Schema.NonEmptyString,
    description: Schema.optionalKey(Schema.String),
  },
  output: LinearIssue.fields,
  errors: [
    SecretMissing,
    LinearAccessDenied,
    LinearRequestFailed,
    LinearTeamNotFound,
  ],
  secrets: LINEAR_SECRETS,
}) {}
