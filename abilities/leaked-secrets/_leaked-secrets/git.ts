import { Effect, FileSystem } from "effect";
import { makeExecute } from "suco/commands";
import { failed } from "./index.ts";

export const ENV = {
  // In a Git hook, these are about another repository.
  GIT_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_WORK_TREE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  // These two change what Git prints.
  GIT_DIFF_OPTS: undefined,
  GIT_TRACE: undefined,
  // Each commit as it was made, also if somebody put another one in its place.
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_GRAFT_FILE: "/dev/null",
  // Git asks no server for old files, and does not start this program of a repository.
  GIT_NO_LAZY_FETCH: "1",
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "core.fsmonitor",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "advice.graftFileDeprecated",
  GIT_CONFIG_VALUE_1: "false",
  // Git would put a part of the copy of an index into the repository.
  GIT_CONFIG_KEY_2: "core.splitIndex",
  GIT_CONFIG_VALUE_2: "false",
};

/**
 * gitleaks reads the text of `git log`. At a line that it does not expect, it can stop without an error, so
 * no setting of the user may change the form of this text. `--text` is for a file that Git calls binary, only
 * because an attribute of the repository says so.
 */
const LOG = [
  "--full-history --format=medium --date=default --encoding=UTF-8 --root",
  "--no-abbrev-commit --no-decorate --no-notes --no-mailmap --no-show-signature",
  "--src-prefix=a/ --dst-prefix=b/ -M --no-relative --submodule=short",
  "--inter-hunk-context=0 -O/dev/null --no-color --no-textconv --no-ext-diff --text",
].join(" ");

/** A key that nobody has. It is in two parts, because a scanner looks at this file too. */
const TEST_KEY = ["ghp_", "Zx9Qw3Er7Ty1Ui5Op2As4Df6Gh8Jk0LpMn4b"].join("");
/** The oldest commit is the last one that Git gives. */
const OLDEST = {
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test",
  GIT_AUTHOR_DATE: "@0 +0000",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test",
  GIT_COMMITTER_DATE: "@0 +0000",
};

/** The commits for gitleaks: how to ask for them, and the last one, which has a test key. */
export interface Commits {
  readonly options: string;
  readonly env: Readonly<Record<string, string>>;
  readonly last: string;
}

/** Make the functions that run Git in a folder. */
export const makeGit = Effect.gen(function* () {
  const execute = yield* makeExecute;
  const fs = yield* FileSystem.FileSystem;

  /** Run Git, and get its exit code and what it printed. It fails if the exit code is not one of `ok`. */
  const git = (
    folder: string,
    args: ReadonlyArray<string>,
    {
      ok = [0],
      stdin = "",
      env = {},
    }: {
      readonly ok?: ReadonlyArray<number>;
      readonly stdin?: string;
      readonly env?: Readonly<Record<string, string>>;
    } = {},
  ) =>
    execute("git", args, { folder, stdin, env: { ...ENV, ...env } }).pipe(
      Effect.mapError(({ reason }) => failed(folder, reason)),
      Effect.filterOrFail(
        ({ exitCode }) => ok.includes(exitCode),
        ({ stderr }) => failed(folder, stderr),
      ),
      Effect.map(({ exitCode, stdout }) => ({ exitCode, text: stdout.trim() })),
    );

  /**
   * Get all commits, or one with what is staged. After them comes one with a test key: if gitleaks does not
   * find it, it did not read to the end. What this makes is in a temporary folder, and never in the repository.
   */
  const getCommits = Effect.fnUntraced(
    function* (folder: string, which: "all" | "staged") {
      const pathOf = (name: string) =>
        git(
          folder,
          `rev-parse --path-format=absolute --git-path ${name}`.split(" "),
        ).pipe(Effect.map(({ text }) => text));
      const temporary = yield* fs.makeTempDirectoryScoped();
      const objects = {
        GIT_OBJECT_DIRECTORY: temporary,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: yield* pathOf("objects"),
      };
      const make = (args: string, stdin = "", more = {}) =>
        git(folder, args.split(" "), {
          stdin,
          env: { ...objects, ...OLDEST, ...more },
        }).pipe(Effect.map(({ text }) => text));

      const file = yield* make("hash-object -w --stdin", TEST_KEY);
      const tree = yield* make("mktree", `100644 blob ${file}\ttest-key\n`);
      const last = yield* make(`commit-tree ${tree} -m test`);
      if (which === "all") {
        return { options: `${LOG} --all ${last}`, env: objects, last };
      }

      // Git can write into the index when it reads it, so this is a copy.
      const index = `${temporary}/index`;
      yield* fs.copyFile(yield* pathOf("index"), index);
      const staged = yield* make("write-tree", "", { GIT_INDEX_FILE: index });
      const HEAD = "rev-parse --verify -q HEAD".split(" ");
      const { text: head } = yield* git(folder, HEAD, { ok: [0, 1] });
      const parent = head === "" ? "" : ` -p ${head}`;
      const next = yield* make(`commit-tree ${staged} -m next${parent}`);
      const options = `${LOG} --no-walk=unsorted ${next} ${last}`;
      return { options, env: objects, last };
    },
    (work, folder) =>
      work.pipe(
        Effect.catchTag("PlatformError", ({ message }) =>
          failed(folder, message),
        ),
      ),
  );

  /** The top folder of the repository. */
  const findRoot = (folder: string) =>
    git(folder, ["rev-parse", "--show-toplevel"]).pipe(
      Effect.map(({ text }) => text),
    );
  return { git, getCommits, findRoot };
});
