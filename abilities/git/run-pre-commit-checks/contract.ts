import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { upTo } from "../_git/index.ts";

const { Array, Boolean, Finite, Int, Literals, optionalKey, String, Struct } =
  Schema;

/** Nobody knows if a commit would pass, because no check ran, or not to its end. */
export class ChecksNotRun extends Schema.TaggedError<ChecksNotRun>()(
  "ChecksNotRun",
  { folder: String, reason: String },
) {}

export const Check = Struct({
  name: String,
  status: Literals(["passed", "failed", "skipped"]),
  seconds: optionalKey(Finite),
  output: optionalKey(
    String.annotate({
      description:
        "What it printed, at most the last 3000 characters. If the tool is the only check here, this has all its checks",
    }),
  ),
});

export class RunPreCommitChecks extends Ability("run-pre-commit-checks", {
  description:
    "Would a commit pass the pre-commit checks, and if not, what is wrong? Call it before `git commit`, after you staged your files. It runs prek, pre-commit, lefthook or the Git hook, such as of husky, and commits nothing. Gives the time of each check, the output of those that failed, and the files that they changed. The checks are programs of the repository and run with your rights, also if nobody installed them as a hook yet. So read them first in a repository that you do not know.",
  effect: "writes",
  input: {
    folder: optionalKey(String),
    allFiles: optionalKey(
      Boolean.annotate({
        description:
          "Check each file in Git, and not only what is staged. A Git hook cannot do this",
      }),
    ),
    timeoutSeconds: upTo(1, 600, "For all checks together. Default: 180"),
  },
  output: {
    passed: Boolean.annotate({
      description:
        "Only true if all passed, and changed or staged no file. If they did, look at it, stage it, and call this again",
    }),
    tool: Literals(["prek", "pre-commit", "lefthook", "git-hook"]),
    seconds: Finite,
    checks: Array(Check),
    changedFiles: Array(String).annotate({
      description:
        "At most 100, changed or staged by the checks, or by somebody else meanwhile",
    }),
    moreChangedFiles: Int,
  },
  errors: [ChecksNotRun, CommandFailed],
}) {}
