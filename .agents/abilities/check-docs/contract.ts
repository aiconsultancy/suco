import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";

export class DocsUnreadable extends Schema.TaggedError<DocsUnreadable>()(
  "DocsUnreadable",
  { reason: Schema.String },
) {}

export class CheckDocs extends Ability("check-docs", {
  description:
    "What is wrong in the Markdown files of this repository? It finds links that lead nowhere, pages that are not in the contents, commands and abilities that do not exist, inputs that an ability would refuse, and imports of names that Suco does not export. Start it in the top folder of the Suco repository.",
  effect: "reads",
  input: {},
  output: {
    files: Schema.Int,
    problems: Schema.Array(
      Schema.Struct({
        at: Schema.String.annotate({
          description: "The file and the line, such as docs/code.md:12",
        }),
        problem: Schema.String,
      }),
    ),
  },
  errors: [DocsUnreadable, CommandFailed],
}) {}
