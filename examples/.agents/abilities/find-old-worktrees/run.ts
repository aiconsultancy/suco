import { Clock, Effect, FileSystem } from "effect";
import { makeRun } from "suco/commands";
import { FindOldWorktrees } from "./contract.ts";

const DAY = 24 * 60 * 60 * 1000;
const KEEP =
  /^(?:locked|prunable|detached|branch refs\/heads\/(?:main|master)$)/mu;
/** `git ls-files -v` marks a file like this if `git status` does not show its changes. */
const HIDDEN = /^[a-zS] /mu;

const candidatesIn = (list: string) => {
  const worktrees = list
    .trim()
    .split("\n\n")
    .map((text) => ({
      text,
      folder: /^worktree (.*)$/mu.exec(text)?.[1] ?? "",
      branch: /^branch refs\/heads\/(.*)$/mu.exec(text)?.[1] ?? "",
    }));
  return (
    worktrees
      // The first one is the repository itself.
      .slice(1)
      .filter(({ text }) => !KEEP.test(text))
      // Git deletes a worktree together with another one in it.
      .filter(
        ({ folder }) =>
          !worktrees.some((other) => other.folder.startsWith(`${folder}/`)),
      )
      .map(({ folder, branch }) => ({ folder, branch }))
  );
};

export const FindOldWorktreesImplementation = FindOldWorktrees.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const run = yield* makeRun;
    const gitDirectory = (folder: string) =>
      run("git", "-C", folder, "rev-parse", "--absolute-git-dir").pipe(
        Effect.map((text) => text.trim()),
      );
    // Git writes the index at each commit, checkout and `git add`. Without one, it is not old.
    const lastUse = (directory: string) =>
      fs.stat(`${directory}/index`).pipe(
        Effect.flatMap(({ mtime }) => Effect.fromOption(mtime)),
        Effect.map((time) => time.getTime()),
        Effect.orElseSucceed(() => Infinity),
      );
    // It must not write the index, or hide new files because of a setting.
    const isClean = Effect.fn(function* (folder: string) {
      const git = ["--no-optional-locks", "-C", folder];
      const status = ["status", "--porcelain", "--untracked-files=normal"];
      return (
        (yield* run("git", ...git, ...status)) === "" &&
        !HIDDEN.test(yield* run("git", ...git, "ls-files", "-v"))
      );
    });

    return Effect.fn(function* ({ days }) {
      const list = yield* run("git", "worktree", "list", "--porcelain");
      const here = yield* gitDirectory(".");
      const now = yield* Clock.currentTimeMillis;
      const worktrees = yield* Effect.filter(
        candidatesIn(list),
        Effect.fn(function* ({ folder }) {
          const directory = yield* gitDirectory(folder);
          return (
            directory !== here &&
            now - (yield* lastUse(directory)) >= days * DAY &&
            (yield* isClean(folder))
          );
        }),
      );
      return { worktrees };
    });
  }),
);
