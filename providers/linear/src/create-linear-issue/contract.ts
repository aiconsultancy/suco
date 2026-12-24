import { Ability } from "suco";
import {
  LINEAR_SECRETS,
  LINEAR_ERRORS,
  LinearIssue,
  NEW_ISSUE,
} from "../../client/index.ts";

export class CreateLinearIssue extends Ability("create-linear-issue", {
  description:
    "Create an issue in a Linear team. `team` is the key in its issue numbers, such as ENG. `description` is Markdown. After `LinearRequestFailed` the issue can exist, so do not repeat the call: use `ensure-linear-issue`.",
  effect: "writes",
  input: NEW_ISSUE,
  output: LinearIssue.fields,
  errors: LINEAR_ERRORS,
  secrets: LINEAR_SECRETS,
}) {}
