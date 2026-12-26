import { Effect } from "effect";
import { makeRun } from "suco/commands";
import { CheckDiskSpace } from "../check-disk-space/contract.ts";
import { FindOldWorktrees } from "../find-old-worktrees/contract.ts";
import { FreeDiskSpace } from "./contract.ts";

export const FreeDiskSpaceImplementation = FreeDiskSpace.implement(
  Effect.gen(function* () {
    const checkDiskSpace = yield* CheckDiskSpace;
    const findOldWorktrees = yield* FindOldWorktrees;
    const run = yield* makeRun;

    return Effect.fn(function* ({ belowPercent, days }) {
      const { freePercent } = yield* checkDiskSpace({});
      if (freePercent >= belowPercent) {
        return { freePercent, removed: [], failed: [] };
      }
      const { worktrees } = yield* findOldWorktrees({ days });
      // Without `--force`, Git refuses if somebody started to work there.
      const [removed, failed] = yield* Effect.partition(worktrees, (worktree) =>
        run("git", "worktree", "remove", worktree.folder).pipe(
          Effect.as(worktree),
        ),
      );
      const after = yield* checkDiskSpace({});
      return { freePercent: after.freePercent, removed, failed };
    });
  }),
);
