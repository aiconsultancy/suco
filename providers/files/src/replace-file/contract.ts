import { Schema } from "effect";
import { Ability } from "suco";
import { FileNotWritten } from "../write-file/contract.ts";

export class ReplaceFile extends Ability("replace-file", {
  description:
    "Write text to a file and create its parent folders. If there is a file already, its text is lost.",
  effect: "destroys",
  input: { path: Schema.NonEmptyString, contents: Schema.String },
  output: { path: Schema.String },
  errors: [FileNotWritten],
}) {}
