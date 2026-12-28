import { Schema } from "effect";
import { Ability, StateUnavailable } from "suco";
import { FileExists, FileNotWritten, WriteFile } from "suco/files";
import { ReadResults } from "suco/history";

export class WriteStatusPage extends Ability("write-status-page", {
  description:
    "Write a local status.html from the last five checks of each selected site. Use the exact URL from check-sites and a short display name.",
  effect: "writes",
  input: {
    sites: Schema.NonEmptyArray(
      Schema.Struct({
        name: Schema.String.check(
          Schema.isPattern(/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u),
        ),
        url: Schema.NonEmptyString,
      }),
    ),
  },
  output: { path: Schema.String },
  errors: [StateUnavailable, FileExists, FileNotWritten],
  uses: [ReadResults, WriteFile],
}) {}
