import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";

export class ListChanges extends Ability("list-changes", {
  description:
    "List the commits of this project since its last tag, with the newest first.",
  effect: "reads",
  input: {},
  output: { tag: Schema.String, commits: Schema.Array(Schema.String) },
  errors: [CommandFailed],
}) {}
