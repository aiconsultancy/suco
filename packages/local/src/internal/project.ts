import { Effect, FileSystem, Path } from "effect";

/** The folder that a worktree shares with the other worktrees of its repository. */
const repositoryOf = Effect.fnUntraced(function* (git: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const { type } = yield* fs.stat(git);
  if (type === "Directory") {
    return yield* fs.realPath(git);
  }
  // In a worktree, `.git` is a file that has the path of its Git folder.
  const link = yield* fs.readFileString(git);
  const own = paths.resolve(
    paths.dirname(git),
    link.replace(/^gitdir:/u, "").trim(),
  );
  return yield* fs.readFileString(paths.join(own, "commondir")).pipe(
    Effect.map((common) => paths.resolve(own, common.trim())),
    Effect.orElseSucceed(() => own),
    Effect.flatMap(fs.realPath),
  );
});

/**
 * The project that `directory` is in. Its `root` is the top folder of the Git
 * worktree, and its `id` is the repository, which all worktrees share. Without a
 * repository, both are the directory.
 */
export const projectOf = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const start = yield* fs.realPath(directory);
  let root = start;
  while (!(yield* fs.exists(paths.join(root, ".git")))) {
    const parent = paths.dirname(root);
    if (parent === root) {
      return { root: start, id: start };
    }
    root = parent;
  }
  return { root, id: yield* repositoryOf(paths.join(root, ".git")) };
});
