import { Effect, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { AbilityName, Namespace } from "suco";
import { AbilitiesNotAdded } from "../errors.ts";
import { isHelper, isRunFile, isWorkflowFile } from "./offer.ts";

const PATIENCE = "2 minutes";

/** An address and, after `#`, a ref. The ref cannot look like an option or a refspec. */
const SOURCE = /^([^#]+)(?:#([^:+-][^:]*))?$/u;

const isNamespace = Schema.is(Namespace);

/** Where the abilities are that people add by a name, such as `github-pages`. */
export const OF_SUCO = "https://github.com/aiconsultancy/suco.git";
const BY_NAME = /^[a-z][a-z0-9-]*$/u;

const ON_GITHUB = /^[\w-][\w.-]*\/[\w.-]+$/u;

/** A path that looks like a URL, such as `C:/Users/laranja/tools`. */
const ON_WINDOWS = /^[A-Za-z]:[\\/]/u;

/** The owner of the repository. A path on this computer has none. */
const ownerOf = (repository: string) => {
  const url = URL.canParse(repository) ? new URL(repository) : undefined;
  if (url?.protocol === "file:" || ON_WINDOWS.test(repository)) {
    return undefined;
  }
  // `git@host:owner/repo` is not a URL.
  const path = url?.pathname ?? /^[^/]+:([^/].*)$/u.exec(repository)?.[1] ?? "";
  const [owner, repo] = path.split("/").filter(Boolean);
  return repo === undefined ? undefined : owner;
};

/**
 * The namespace is the owner: `laranja` for `https://github.com/Laranja/tools.git`.
 * Two owners must not get the same one, so this changes only what no host uses to
 * tell them apart: upper case, and the `~` before each user of SourceHut.
 */
const namespaceOf = Effect.fnUntraced(function* (repository: string) {
  const owner = ownerOf(repository);
  if (owner === undefined) {
    return undefined;
  }
  const namespace = owner
    .replace(/^~/u, "")
    .replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
  return isNamespace(namespace)
    ? namespace
    : yield* AbilitiesNotAdded.make({
        repository,
        reason: `The owner ${owner} cannot be a namespace, which has only letters, digits and single hyphens. Clone the repository, and add it by its path`,
      });
});

/** Without the settings of the user, a repository cannot start the filters in them. */
const NO_SETTINGS = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

interface Source {
  readonly repository: string;
  /** None if the user did not say it, for abilities of Suco. */
  readonly ref: string | undefined;
  readonly namespace?: string | undefined;
  /** Of abilities of Suco, such as `github-pages`. */
  readonly name?: string;
}

/**
 * Read `owner/repo`, a Git URL, a path or the name of abilities of Suco, with an optional `#` and a
 * branch, tag or full commit after it.
 */
export const parseSource = Effect.fnUntraced(function* (
  source: string,
): Effect.fn.Return<Source, AbilitiesNotAdded, Path.Path> {
  const paths = yield* Path.Path;
  const [, address, given] = SOURCE.exec(source) ?? [];
  const ref = given ?? "HEAD";
  if (address === undefined) {
    return yield* AbilitiesNotAdded.make({
      repository: "",
      reason:
        "Use a name such as github-pages, owner/repo, a Git URL or a path, or one with #<branch>",
    });
  }
  if (BY_NAME.test(address)) {
    return { repository: OF_SUCO, name: address, ref: given };
  }
  if (ON_GITHUB.test(address)) {
    const repository = `https://github.com/${address}.git`;
    return { repository, ref, namespace: yield* namespaceOf(repository) };
  }
  if (address.startsWith(".")) {
    return { repository: paths.resolve(address), ref, namespace: undefined };
  }
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (
    url &&
    (url.password || url.search || (url.username && url.protocol !== "ssh:"))
  ) {
    // The address is kept in a file next to the ability, and is printed.
    return yield* AbilitiesNotAdded.make({
      repository: url.host + url.pathname,
      reason: "Its URL has a secret. Use a Git credential helper instead",
    });
  }
  return { repository: address, ref, namespace: yield* namespaceOf(address) };
});

const isAbility = Schema.is(AbilityName);

/** Match findOffer's precedence using only Git tree entries. */
export const collectionPaths = (
  files: ReadonlySet<string>,
  places: ReadonlyArray<string>,
) => {
  for (const place of places) {
    const prefix = place === "." ? "" : place + "/";
    const folders = new Set<string>();
    let offered = false;
    for (const file of files) {
      if (!file.startsWith(prefix)) {
        continue;
      }
      const [name = "", entry, deeper] = file.slice(prefix.length).split("/");
      if (entry === undefined) {
        continue;
      }
      const folder = prefix + name;
      if (isHelper(name)) {
        folders.add(folder);
      } else if (
        isAbility(name) &&
        deeper === undefined &&
        (isWorkflowFile(entry) ||
          (isRunFile(entry) && files.has(folder + "/contract.ts")))
      ) {
        folders.add(folder);
        offered = true;
      }
    }
    if (offered) {
      return { prefix, folders };
    }
  }
  return { prefix: "", folders: new Set<string>() };
};

/** Put the abilities of one commit, which are in `places`, in `directory`, and get its hash. */
export const checkOut = Effect.fnUntraced(
  function* (
    repository: string,
    ref: string,
    directory: string,
    places: ReadonlyArray<string>,
    select: typeof collectionPaths = collectionPaths,
  ) {
    const paths = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const gitDirectory = paths.join(directory, ".git");

    const git = (
      settings: Readonly<Record<string, string>>,
      ...args: ReadonlyArray<string>
    ) =>
      Effect.gen(function* () {
        const { stdout, stderr, exitCode } = yield* spawner.spawn(
          ChildProcess.make("git", args, {
            // In a Git hook, these have the paths of the user's own repository.
            env: {
              ...settings,
              GIT_DIR: gitDirectory,
              GIT_COMMON_DIR: gitDirectory,
              GIT_WORK_TREE: directory,
              GIT_INDEX_FILE: paths.join(gitDirectory, "index"),
              GIT_OBJECT_DIRECTORY: paths.join(gitDirectory, "objects"),
              GIT_TERMINAL_PROMPT: "0",
            },
            extendEnv: true,
            stdin: "ignore",
          }),
        );
        const [output, problem, code] = yield* Effect.all(
          [
            stdout.pipe(Stream.decodeText, Stream.mkString),
            stderr.pipe(Stream.decodeText, Stream.mkString),
            exitCode,
          ],
          { concurrency: "unbounded" },
        );
        return code === 0
          ? output.trim()
          : yield* AbilitiesNotAdded.make({
              repository,
              reason: problem.trim(),
            });
      }).pipe(Effect.scoped);

    yield* git(NO_SETTINGS, "init", "--quiet");
    // GitHub supports partial fetches. Other servers can require a full fetch.
    const partial = repository.startsWith("https://github.com/");
    yield* git(
      {},
      "fetch",
      "--quiet",
      "--depth=1",
      ...(partial ? ["--filter=blob:none"] : []),
      "--",
      repository,
      ref,
    );
    const commit = yield* git(NO_SETTINGS, "rev-parse", "FETCH_HEAD^{commit}");
    const checkout = ["-c", "core.symlinks=false", "checkout", "--quiet"];
    if (!partial) {
      yield* git(NO_SETTINGS, ...checkout, "--detach", commit);
      return commit;
    }
    const tree = yield* git(NO_SETTINGS, "ls-tree", "-rz", commit);
    const blobs = new Map<string, string>();
    for (const row of tree.split("\0")) {
      const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/su.exec(row);
      if (match?.[1] && match[2]) {
        blobs.set(match[2], match[1]);
      }
    }
    const { prefix, folders } = select(new Set(blobs.keys()), places);
    if (folders.size === 0) {
      return commit;
    }
    // Fetch with user credentials before checkout, which disables user filters.
    const ids = new Set<string>();
    for (const [file, id] of blobs) {
      if (
        file.startsWith(prefix) &&
        folders.has(file.slice(0, file.indexOf("/", prefix.length)))
      ) {
        ids.add(id);
      }
    }
    const objects = [...ids];
    for (let i = 0; i < objects.length; i += 512) {
      yield* git(
        {},
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        "--",
        repository,
        ...objects.slice(i, i + 512),
      );
    }
    yield* git(NO_SETTINGS, ...checkout, commit, "--", ...folders);
    return commit;
  },
  (effect, repository) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: PATIENCE,
        orElse: () =>
          AbilitiesNotAdded.make({
            repository,
            reason: `Git did not finish in ${PATIENCE}`,
          }),
      }),
    ),
);
