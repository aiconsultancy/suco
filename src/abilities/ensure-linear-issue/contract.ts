import { Schema } from "effect";
import { Ability, SecretMissing } from "../../ability/index.ts";
import {
  LinearAccessDenied,
  LinearIssue,
  LinearRequestFailed,
  LinearTeamNotFound,
} from "../../linear/index.ts";
import { CreateLinearIssue } from "../create-linear-issue/contract.ts";
import { FindLinearIssues } from "../find-linear-issues/contract.ts";

export class EnsureLinearIssue extends Ability("ensure-linear-issue", {
  description:
    "Get the open issue with this title in a Linear team, or create it if there is none. Use it to report a problem that can occur again: a second report does not add a second issue.",
  effect: "writes",
  input: {
    team: Schema.NonEmptyString,
    title: Schema.NonEmptyString,
    description: Schema.optionalKey(Schema.String),
  },
  output: { issue: LinearIssue, created: Schema.Boolean },
  errors: [
    SecretMissing,
    LinearAccessDenied,
    LinearRequestFailed,
    LinearTeamNotFound,
  ],
  uses: [FindLinearIssues, CreateLinearIssue],
}) {}
