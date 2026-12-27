import { Schema } from "effect";
import { Ability } from "suco";
import { errors, problem, secrets, timeoutSeconds } from "../_pdf/index.ts";

const Pages = Schema.String.check(
  Schema.isPattern(/^(?:\d+|z)(?:-(?:\d+|z))?(?:,(?:\d+|z)(?:-(?:\d+|z))?)*$/u),
).annotate({
  description:
    "Such as `1-3,5`. `z` is the last page, and `z-1` is all from the end to the start",
});

export class CreatePdf extends Ability("create-pdf", {
  description:
    "Make a new PDF file from pages of one or more PDF files: join them, take only some pages, change their order or turn them. The new file has no password and no protection, also if a source has one. Bookmarks and attached files of the sources are not in it.",
  effect: "destroys",
  input: {
    file: Schema.NonEmptyString.annotate({ description: "The new file" }),
    sources: Schema.NonEmptyArray(
      Schema.Struct({
        file: Schema.NonEmptyString,
        pages: Schema.optionalKey(Pages),
      }),
    ),
    rotate: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          pages: Pages,
          degrees: Schema.Literals([90, 180, 270]),
        }),
      ).annotate({ description: "Turn pages of the new file clockwise" }),
    ),
    replace: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Replace `file` if it is there, also if it is a source",
      }),
    ),
    timeoutSeconds,
  },
  output: { path: Schema.String, pages: Schema.Int, problem },
  errors,
  secrets,
}) {}
