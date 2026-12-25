import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { CheckDiskSpace } from "../check-disk-space/contract.ts";
import {
  Days,
  FindOldWorktrees,
  Worktree,
} from "../find-old-worktrees/contract.ts";

export class FreeDiskSpace extends Ability("free-disk-space", {
  description:
    "If less than `belowPercent` of the disk is free, delete the worktrees that `find-old-worktrees` finds. This also deletes the files in them that Git ignores, such as `node_modules` and `.env`. The branches stay. Show the user what `find-old-worktrees` finds before you call this.",
  effect: "destroys",
  input: {
    belowPercent: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 100 }),
    ),
    days: Days,
  },
  output: {
    freePercent: Schema.Int,
    removed: Schema.Array(Worktree),
    failed: Schema.Array(CommandFailed),
  },
  errors: [CommandFailed],
  uses: [CheckDiskSpace, FindOldWorktrees],
}) {}
