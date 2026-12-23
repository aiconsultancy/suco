import { Schema } from "effect";
import { Ability } from "../../ability/index.ts";

export class FileExists extends Schema.TaggedError<FileExists>()("FileExists", {
  path: Schema.String,
}) {}

export class FileNotWritten extends Schema.TaggedError<FileNotWritten>()(
  "FileNotWritten",
  { path: Schema.String, reason: Schema.String },
) {}

export class WriteFile extends Ability("write-file", {
  description:
    "Write text to a file and create its parent folders. Refuses to replace a file unless `overwrite` is true.",
  effect: "destroys",
  input: {
    path: Schema.NonEmptyString,
    contents: Schema.String,
    overwrite: Schema.Boolean,
  },
  output: { path: Schema.String },
  errors: [FileExists, FileNotWritten],
}) {}
