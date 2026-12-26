import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";

export class SourcesUnreadable extends Schema.TaggedError<SourcesUnreadable>()(
  "SourcesUnreadable",
  { reason: Schema.String },
) {}

export class CheckComments extends Ability("check-comments", {
  description:
    "Which comments in the TypeScript and JavaScript files of this repository are out of date? It finds those that name something between backticks, such as a function, a file or an ability, that is nowhere in the repository except in comments. It cannot say if the rest of a comment is still true.",
  effect: "reads",
  input: {},
  output: {
    comments: Schema.Int,
    problems: Schema.Array(
      Schema.Struct({
        at: Schema.String.annotate({
          description: "The file and the line, such as plugins/build.ts:12",
        }),
        names: Schema.Array(Schema.String),
      }),
    ),
  },
  errors: [SourcesUnreadable, CommandFailed],
}) {}
