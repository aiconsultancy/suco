import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "../_commands/run.ts";

export class EmailNotPrivate extends Schema.TaggedError<EmailNotPrivate>()(
  "EmailNotPrivate",
  { email: Schema.String, next: Schema.String },
) {}

export class StartWork extends Ability("start-work", {
  description:
    "Make a branch from the latest `main` in its own worktree beside this one, with the dependencies installed, so that several agents can work at the same time. It stops if the commits would show a private email address.",
  effect: "writes",
  input: {
    branch: Schema.String.check(
      Schema.isPattern(/^[a-z]+\/[a-z0-9]+(?:-[a-z0-9]+)*$/u, {
        description: "A type and a name, such as `feat/share-abilities`",
      }),
    ),
  },
  output: { folder: Schema.String },
  errors: [CommandFailed, EmailNotPrivate],
}) {}
