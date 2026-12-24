import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "../_commands/run.ts";

export class SourceNotFetched extends Schema.TaggedError<SourceNotFetched>()(
  "SourceNotFetched",
  { reason: Schema.String },
) {}

export class FetchEffectSource extends Ability("fetch-effect-source", {
  description:
    "Clone the sources of the installed version of Effect into `.local/effect`, to read its guides and tests, which `node_modules` does not have. Never import them. Start it in the top folder of a project.",
  effect: "writes",
  input: {},
  output: { folder: Schema.String, tag: Schema.String },
  errors: [SourceNotFetched, CommandFailed],
}) {}
