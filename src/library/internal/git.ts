import { Effect, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { AbilitiesNotAdded } from "../errors.ts";

const PATIENCE = "2 minutes";

/** An address, and what comes after `#`, which is not an option or a refspec. */
const SOURCE = /^([^#]+)(?:#([^:+-][^:]*))?$/u;

const ON_GITHUB = /^[\w-][\w.-]*\/[\w.-]+$/u;

/** Without the settings of the user, a repository cannot start their filters. */
const NO_SETTINGS = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

/**
 * Read `owner/repo`, a Git URL or a path, with an optional `#` and a branch, tag
 * or full commit after it.
 */
export const parseSource = Effect.fnUntraced(function* (source: string) {
  const paths = yield* Path.Path;
  const [, address, ref = "HEAD"] = SOURCE.exec(source) ?? [];
  if (address === undefined) {
    return yield* AbilitiesNotAdded.make({
      repository: "",
      reason: "Use owner/repo, a Git URL or a path, or one with #<branch>",
    });
  }
  if (ON_GITHUB.test(address)) {
    return { repository: `https://github.com/${address}.git`, ref };
  }
  if (address.startsWith(".")) {
    return { repository: paths.resolve(address), ref };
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
  return { repository: address, ref };
});

/** Put the files of one commit in `directory`, and get the hash of the commit. */
export const checkOut = Effect.fnUntraced(
  function* (repository: string, ref: string, directory: string) {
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
              GIT_WORK_TREE: directory,
              GIT_INDEX_FILE: paths.join(gitDirectory, "index"),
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
    // This needs the settings of the user, for example their credentials.
    yield* git({}, "fetch", "--quiet", "--depth=1", "--", repository, ref);
    // A link could point to a file of the user, so Git writes its path as text.
    yield* git(
      NO_SETTINGS,
      "-c",
      "core.symlinks=false",
      "checkout",
      "--quiet",
      "--detach",
      "FETCH_HEAD",
    );
    return yield* git(NO_SETTINGS, "rev-parse", "HEAD");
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
