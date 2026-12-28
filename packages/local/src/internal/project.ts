import { Effect, FileSystem, Path, Schema } from "effect";
import { ProjectName } from "suco/state";
import { ProjectUnnamed } from "../errors.ts";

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

/** Not `git@host:path`, which is no URL, and not a path such as `C:/tools`. */
const ON_SSH = /^(?:[^@/]+@)?([\w.-]+):(?!\/\/)(.+)$/u;
/** An SSH alias can name a different host on each computer. */
const HOST = /\.(?:[a-z]{2,}|xn--[a-z\d-]+|\d+)$/u;
const isName = Schema.is(ProjectName);

/** The host and repository path identify a remote without exposing credentials. */
export const nameOfAddress = (address: string) => {
  const url = URL.parse(address);
  const [host = "", path = ""] =
    url && /^(?:https?|ssh|git):$/u.test(url.protocol)
      ? [url.hostname, url.pathname]
      : (ON_SSH.exec(address)?.slice(1) ?? []);
  // URL already removes the default ports of HTTP and HTTPS.
  const port =
    url?.port &&
    !(url.protocol === "ssh:" && url.port === "22") &&
    !(url.protocol === "git:" && url.port === "9418")
      ? `@${url.port}`
      : "";
  const name = `${host}${port}/${path.replace(/^\/+|\/+$/gu, "").replace(/\.git$/u, "")}`;
  return HOST.test(host.toLowerCase()) && isName(name)
    ? name.toLowerCase()
    : undefined;
};

const ORIGIN = /^\[remote "origin"\]\s*(?:\n(?!\[).*)*?\n\s*url\s*=\s*(\S+)/mu;
/** The name of the project that `directory` is in, from the address of its `origin`. */
export const projectNameOf = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const { id, root } = yield* projectOf(directory);
  if (id === root) {
    return yield* ProjectUnnamed.make();
  }
  const settings = yield* fs
    .readFileString(paths.join(id, "config"))
    .pipe(Effect.orElseSucceed(() => ""));
  const [, address = ""] = ORIGIN.exec(settings) ?? [];
  return nameOfAddress(address) ?? (yield* ProjectUnnamed.make());
});
