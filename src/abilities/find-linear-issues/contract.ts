import { Schema } from "effect";
import { Ability, SecretMissing } from "../../ability/index.ts";
import {
  LINEAR_SECRETS,
  LinearAccessDenied,
  LinearIssue,
  LinearRequestFailed,
  LinearTeamNotFound,
} from "../../linear/index.ts";

export class FindLinearIssues extends Ability("find-linear-issues", {
  description:
    "List the issues of a Linear team, open and closed, newest first. `team` is the key in its issue numbers, such as ENG. Give `title` to get only the issues with that exact title, in upper or lower case. Set `openOnly` to leave out the completed, canceled and duplicate ones. A page has 50 issues: to get the next one, give `next` as `after`.",
  effect: "reads",
  input: {
    team: Schema.NonEmptyString,
    title: Schema.optionalKey(Schema.NonEmptyString),
    openOnly: Schema.optionalKey(Schema.Boolean),
    after: Schema.optionalKey(Schema.String),
  },
  output: {
    issues: Schema.Array(LinearIssue),
    next: Schema.NullOr(Schema.String),
  },
  errors: [
    SecretMissing,
    LinearAccessDenied,
    LinearRequestFailed,
    LinearTeamNotFound,
  ],
  secrets: LINEAR_SECRETS,
}) {}
