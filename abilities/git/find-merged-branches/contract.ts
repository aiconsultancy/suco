import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { timeoutSeconds } from "../_git/index.ts";

export class MainBranchNotFound extends Schema.TaggedError<MainBranchNotFound>()(
  "MainBranchNotFound",
  { branch: Schema.String, branches: Schema.Array(Schema.String) },
) {}

export class FindMergedBranches extends Ability("find-merged-branches", {
  description:
    "Find local branches whose work is already in the main branch: branches whose commits it has, and branches where a merge would change nothing. It gives the command to delete each branch and deletes nothing. Checked-out branches, here or in a linked worktree, are left out.",
  effect: "reads",
  input: {
    folder: Schema.optionalKey(Schema.NonEmptyString),
    main: Schema.optionalKey(Schema.NonEmptyString),
    timeoutSeconds,
  },
  output: {
    repository: Schema.String,
    main: Schema.String,
    branches: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        commit: Schema.String,
        how: Schema.Literals(["merged", "squash"]),
        delete: Schema.String,
      }),
    ),
    note: Schema.optionalKey(Schema.String),
  },
  errors: [MainBranchNotFound, CommandFailed],
}) {}
