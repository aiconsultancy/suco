import { Clock, Effect, FileSystem, Option } from "effect";
import { CommandFailed, makeRun } from "suco/commands";
import { FindOldWorktrees } from "./contract.ts";

const DAY = 24 * 60 * 60 * 1000;
const KEEP =
  /^(?:locked|prunable|detached|branch refs\/heads\/(?:main|master)$)/mu;

const candidatesIn = (list: string) =>
  list
    .trim()
    .split("\n\n")
    // The first one is the repository itself.
    .slice(1)
    .filter((text) => !KEEP.test(text))
    .map((text) => ({
      folder: /^worktree (.*)$/mu.exec(text)?.[1] ?? "",
      branch: /^branch refs\/heads\/(.*)$/mu.exec(text)?.[1] ?? "",
    }));

export const FindOldWorktreesLive = FindOldWorktrees.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const run = yield* makeRun;
    const gitDirectory = (folder: string) =>
      run("git", "-C", folder, "rev-parse", "--absolute-git-dir").pipe(
        Effect.map((text) => text.trim()),
      );
    // Git writes the index at each commit, checkout and `git add`.
    const lastUse = (directory: string) =>
      fs.stat(`${directory}/index`).pipe(
        Effect.map(({ mtime }) => Option.getOrThrow(mtime).getTime()),
        Effect.catchTag("PlatformError", ({ message }) =>
          CommandFailed.make({ command: "stat", reason: message }),
        ),
      );

    return Effect.fn(function* ({ days }) {
      const list = yield* run("git", "worktree", "list", "--porcelain");
      const here = yield* gitDirectory(".");
      const now = yield* Clock.currentTimeMillis;
      const worktrees = yield* Effect.filter(
        candidatesIn(list),
        Effect.fn(function* ({ folder }) {
          const directory = yield* gitDirectory(folder);
          if (
            directory === here ||
            now - (yield* lastUse(directory)) < days * DAY
          ) {
            return false;
          }
          // It must not write the index, or hide new files because of a setting.
          const git = ["--no-optional-locks", "-C", folder];
          const status = ["status", "--porcelain", "--untracked-files=normal"];
          return (yield* run("git", ...git, ...status)) === "";
        }),
      );
      return { worktrees };
    });
  }),
);
