import { Effect, Schema } from "effect";
import { CommandFailed, makeExecute } from "suco/commands";

/** The settings of a repository can name programs. With these, Git does not run them. */
const SAFE = [
  "--no-pager",
  "--no-replace-objects",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.pager=cat",
  "-c",
  "log.showSignature=false",
  "-c",
  "advice.graftFileDeprecated=false",
];
/** In a Git hook, these are about another repository. */
export const NO_HOOK = {
  GIT_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_WORK_TREE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
};
const ENV = {
  ...NO_HOOK,
  GIT_GRAFT_FILE: "/dev/null",
  GIT_OPTIONAL_LOCKS: "0",
};

export const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
export const upTo = (minimum: number, maximum: number, description: string) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum, maximum })).annotate({
      description,
    }),
  );
export const timeoutSeconds = upTo(1, 300, "For each call of Git. Default: 30");

/** Make a function that runs Git in a folder. It fails if the exit code is not one of `ok`. */
export const makeGit = Effect.map(
  makeExecute,
  (execute) =>
    (folder: string, seconds = 30) =>
    (
      args: ReadonlyArray<string>,
      ok: ReadonlyArray<number> = [0],
      extra: Readonly<Record<string, string>> = {},
    ) => {
      const failed = (reason: string) =>
        CommandFailed.make({ command: `git ${args.join(" ")}`, reason });
      return execute("git", [...SAFE, "-C", folder, ...args], {
        env: { ...ENV, ...extra },
      }).pipe(
        Effect.timeoutOrElse({
          duration: `${seconds} seconds`,
          orElse: () => failed(`No answer in ${String(seconds)} seconds`),
        }),
        Effect.filterOrFail(
          ({ exitCode }) => ok.includes(exitCode),
          ({ exitCode, stderr }) =>
            failed(stderr.trim() || `Exit code ${String(exitCode)}`),
        ),
      );
    },
);
