import { Schema } from "effect";
import { Ability } from "suco";
import {
  notSeen,
  ScanFailed,
  timeoutSeconds,
} from "../_leaked-secrets/index.ts";

const { Array, Boolean, Int, optionalKey, String, Struct } = Schema;

export class FindSecretsInFiles extends Ability("find-secrets-in-files", {
  description:
    "Am I about to commit a password, a token or a key, or is there one in the files of a folder? Before `git commit`, stage your files and call it with `staged`. Gives the rule, the file and the line, and never the secret. It uses gitleaks, which knows a secret only by its form, so one can still be there. `run-pre-commit-checks` runs the checks of the repository, which often do this too.",
  effect: "reads",
  input: {
    folder: optionalKey(String),
    staged: optionalKey(
      Boolean.annotate({
        description:
          "Look only at what is staged, in the whole repository. Default: false, for all files in the folder",
      }),
    ),
    timeoutSeconds,
  },
  output: {
    folder: String.annotate({ description: "The files are below this one" }),
    secrets: Array(
      Struct({
        rule: String.annotate({ description: "The kind, such as github-pat" }),
        file: String,
        line: Int,
        ignored: Boolean.annotate({
          description:
            "Git ignores this file, so the secret is in no commit. It can be right there, as in a `.env`",
        }),
      }),
    ).annotate({ description: "At most 100" }),
    found: Int,
    notSeen,
  },
  errors: [ScanFailed],
}) {}
