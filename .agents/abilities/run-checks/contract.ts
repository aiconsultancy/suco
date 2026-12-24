import { Schema } from "effect";
import { Ability } from "suco";

export class RunChecks extends Ability("run-checks", {
  description:
    "Run the typecheck, the lint and the tests of this repository, and give only the lines that say what is wrong. It takes about a minute.",
  effect: "reads",
  input: {},
  output: {
    passed: Schema.Boolean,
    problems: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  },
}) {}
