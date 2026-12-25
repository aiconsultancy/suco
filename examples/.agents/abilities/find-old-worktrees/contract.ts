import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";

export const Days = Schema.Int.check(Schema.isGreaterThan(0));
export const Worktree = Schema.Struct({
  folder: Schema.String,
  branch: Schema.String,
});

export class FindOldWorktrees extends Ability("find-old-worktrees", {
  description:
    "Find the Git worktrees of this project in which Git changed nothing for some days, and that can go without a loss of work. It leaves out the one you are in, `main` and `master`, and each one that is locked, has no branch, has another worktree in it, or has changes without a commit.",
  effect: "reads",
  input: { days: Days },
  output: { worktrees: Schema.Array(Worktree) },
  errors: [CommandFailed],
}) {}
