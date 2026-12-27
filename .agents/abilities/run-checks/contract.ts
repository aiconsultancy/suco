import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";

export class RunChecks extends Ability("run-checks", {
  description:
    "Do the checks of this repository pass? Runs the typecheck, the lint and the tests side by side, and gives only the lines that say what is wrong, with how long it took and which tests are the slowest.",
  effect: "reads",
  input: {
    onlyAffected: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Run only the tests that your changes can break, also those that are not staged. The hook of a commit then runs nothing again",
      }),
    ),
  },
  output: {
    passed: Schema.Boolean,
    times: Schema.Array(Schema.String),
    problems: Schema.Array(Schema.String),
  },
  errors: [CommandFailed],
}) {}
