import { Schema } from "effect";
import { Ability } from "../../ability/index.ts";
import {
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
  errors: [LinearAccessDenied, LinearRequestFailed, LinearTeamNotFound],
}) {}
