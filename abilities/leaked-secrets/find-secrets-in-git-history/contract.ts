import { Schema } from "effect";
import { Ability } from "suco";
import {
  notSeen,
  ScanFailed,
  timeoutSeconds,
} from "../_leaked-secrets/index.ts";

const { Array, Int, optionalKey, String, Struct } = Schema;

const Secret = Struct({
  rule: String.annotate({ description: "The kind, such as github-pat" }),
  commit: String.annotate({
    description: "The oldest commit that added it, with its date and place",
  }),
  date: String,
  file: String,
  line: Int,
  times: Int.annotate({ description: "How often a commit added it" }),
  nowIn: Array(String).annotate({
    description:
      "The files that have it now, also those that Git ignores. At most 100",
  }),
});

export class FindSecretsInGitHistory extends Ability(
  "find-secrets-in-git-history",
  {
    description:
      "Was a password, a token or a key ever in a commit of a Git repository, also if it is gone from the files now? Gives each secret one time, with its first commit and the files that still have it, and never the secret itself. If you find one, first make a new key and end the old one, because a commit can have copies that nobody can delete. It cannot say if somebody saw it. It uses gitleaks, which knows a secret only by its form, so one can still be there.",
    effect: "reads",
    input: {
      folder: optionalKey(String),
      timeoutSeconds,
    },
    output: {
      folder: String,
      secrets: Array(Secret).annotate({ description: "At most 100" }),
      found: Int,
      notSeen,
    },
    errors: [ScanFailed],
  },
) {}
