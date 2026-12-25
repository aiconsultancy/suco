import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";

const Texts = Schema.Array(Schema.String);

export class CheckPullRequest extends Ability("check-pull-request", {
  description:
    "Say if a pull request of this repository can merge. `waiting` has what needs only time, such as a check that runs. `missing` has what somebody must do, such as a review of the latest commit, a commit that shows a private email address, or a maintainer who reads a change of the rules for agents and tools.",
  effect: "reads",
  input: { number: Schema.Int },
  output: {
    title: Schema.String,
    head: Schema.String,
    ready: Schema.Boolean,
    waiting: Texts,
    missing: Texts,
  },
  errors: [CommandFailed],
}) {}
