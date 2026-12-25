import { Schema } from "effect";
import { Ability } from "suco";

export class EnvUnreadable extends Schema.TaggedError<EnvUnreadable>()(
  "EnvUnreadable",
  { path: Schema.String },
) {}

export class CheckEnv extends Ability("check-env", {
  description:
    "Say which settings of `.env.example` are not in `.env` of this project. It gives only their names, and no values.",
  effect: "reads",
  input: {},
  output: { missing: Schema.Array(Schema.String) },
  errors: [EnvUnreadable],
}) {}
