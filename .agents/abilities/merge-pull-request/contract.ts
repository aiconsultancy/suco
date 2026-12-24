import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "../_commands/run.ts";
import { CheckPullRequest } from "../check-pull-request/contract.ts";

export class NotReadyToMerge extends Schema.TaggedError<NotReadyToMerge>()(
  "NotReadyToMerge",
  { missing: Schema.Array(Schema.String) },
) {}

export class MergePullRequest extends Ability("merge-pull-request", {
  description:
    "Wait at most 20 minutes for the checks of a pull request of this repository, and squash it into `main` if nothing is missing. `summary` is the text of the commit: one or two sentences for the people who use Suco.",
  effect: "writes",
  input: { number: Schema.Int, summary: Schema.NonEmptyString },
  output: { commit: Schema.String },
  errors: [NotReadyToMerge, CommandFailed],
  uses: [CheckPullRequest],
}) {}
