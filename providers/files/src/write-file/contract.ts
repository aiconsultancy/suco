import { Schema } from "effect";
import { Ability } from "suco";

export class FileExists extends Schema.TaggedError<FileExists>()("FileExists", {
  path: Schema.String,
}) {}

export class FileNotWritten extends Schema.TaggedError<FileNotWritten>()(
  "FileNotWritten",
  { path: Schema.String, reason: Schema.String },
) {}

export class WriteFile extends Ability("write-file", {
  description:
    "Write text to a new file and create its parent folders. It never replaces a file.",
  effect: "writes",
  input: {
    path: Schema.NonEmptyString,
    contents: Schema.String,
  },
  output: { path: Schema.String },
  errors: [FileExists, FileNotWritten],
}) {}
