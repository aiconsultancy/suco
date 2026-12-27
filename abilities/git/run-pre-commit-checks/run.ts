import { Duration, Effect, FileSystem, Option, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { makeGit, quote } from "../_git/index.ts";
import { checksOf } from "./checks.ts";
import { ChecksNotRun, RunPreCommitChecks } from "./contract.ts";
import { ENV, GIT_HOOK, type Tool, TOOLS } from "./tools.ts";

const TOP = ["rev-parse", "--show-toplevel"];
const HOOK = ["rev-parse", "--git-path", "hooks/pre-commit"];
const STAGED = ["diff", "--cached", "--quiet", "--no-ext-diff"];
const STATUS = ["status", "--porcelain=v2", "-z", "--no-renames", "-uall"];
/** One line of it: the state of a file with the hash of what is staged, and its name. */
const STATE = /^(1 (?:\S+ ){7}|u (?:\S+ ){9}|\? )(.*)$/su;

const NO_FILE = "It has no file of prek, pre-commit or lefthook";
const NO_HOOK =
  "and no pre-commit hook. That of husky is there only after its installation, such as `npm install`";
const MOST_FILES = 100;
/** prek and pre-commit say where they keep the changes that are not staged. */
const PATCH = / to `?(.+\/(?:patch)?\d+-\d+(?:\.patch)?)/u;

/** What to do if a run was broken off and the tool did not put all back. */
const brokenOff = (
  why: string,
  changedFiles: ReadonlyArray<string>,
  text: string,
) => {
  const patch = PATCH.exec(text)?.[1];
  const place =
    patch === undefined
      ? "look at `git stash list`"
      : `put them back with: git apply ${quote(patch)}`;
  return changedFiles.length === 0
    ? why
    : `${why}, and these files are not as before: ${changedFiles.slice(0, MOST_FILES).join(", ")}. If changes that were not staged are missing, ${place}`;
};

export const RunPreCommitChecksImplementation = RunPreCommitChecks.implement(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const gitIn = yield* makeGit;

    /**
     * Run a command. It gives null if the program is not installed. If the time was over or a signal ended
     * it, there is no exit code, but a reason.
     */
    const run = Effect.fnUntraced(
      function* (root: string, command: string, timeoutSeconds: number) {
        const [program = "", ...args] = command.split(" ");
        const child = yield* spawner.spawn(
          ChildProcess.make(program, args, {
            cwd: root,
            env: ENV,
            extendEnv: true,
            stdin: "ignore",
            killSignal: "SIGINT",
            forceKillAfter: "5 seconds",
          }),
        );
        // During the run, prek and pre-commit take changes that are not staged out of the files. After
        // SIGINT, as of Ctrl-C, they put them back, and after SIGTERM they do not. pre-commit first waits
        // for its checks, and only a second SIGINT ends that. It comes at the end of the scope, before the
        // hard stop.
        const askToStop = child
          .kill({ killSignal: "SIGINT" })
          .pipe(Effect.interruptible, Effect.timeoutOption("10 seconds"));
        let text = "";
        const ended = yield* child.all.pipe(
          Stream.decodeText,
          Stream.runForEach((part) => Effect.sync(() => (text += part))),
          Effect.andThen(child.exitCode),
          Effect.onInterrupt(() => Effect.ignore(askToStop)),
          Effect.timeoutOption(`${timeoutSeconds} seconds`),
          Effect.map(
            Option.match({
              onNone: () => ({
                broken: `Not ready after ${timeoutSeconds} seconds`,
              }),
              onSome: (exitCode) => ({ exitCode }),
            }),
          ),
          Effect.catchTag("PlatformError", ({ message }) =>
            Effect.succeed({
              broken: `Something stopped ${program}: ${message}`,
            }),
          ),
        );
        return { ...ended, text: Bun.stripANSI(text).trim() };
      },
      Effect.scoped,
      Effect.catchIf(
        ({ reason }) => reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );

    /** Run the first tool that is installed. */
    const runFirst = Effect.fnUntraced(function* (
      root: string,
      tools: ReadonlyArray<Tool>,
      allFiles: boolean,
      timeoutSeconds: number,
    ) {
      for (const { name, command } of tools) {
        const [duration, ended] = yield* run(
          root,
          allFiles ? `${command} --all-files` : command,
          timeoutSeconds,
        ).pipe(Effect.timed);
        if (ended !== null) {
          const seconds = Number(Duration.toSeconds(duration).toFixed(2));
          return { tool: name, seconds, ...ended };
        }
      }
      return null;
    });

    /** The files that are not as in the last commit, with what is staged and what is in them. */
    const readChanges = Effect.fnUntraced(function* (root: string) {
      const { stdout } = yield* gitIn(root)(STATUS);
      const lines = stdout.split("\0").filter(Boolean);
      const changes = yield* Effect.forEach(lines, (line) => {
        const [, state = "", file = ""] = STATE.exec(line) ?? [];
        const place = paths.join(root, file);
        // It fails if the file is no link.
        return fs.readLink(place).pipe(
          Effect.catch(() =>
            Effect.map(fs.readFile(place), (bytes) => String(Bun.hash(bytes))),
          ),
          Effect.orElseSucceed(() => "gone"),
          Effect.map((hash) => [file, state + hash] as const),
        );
      });
      return new Map(changes);
    });

    /** The tools for this repository, in the order to try them. */
    const findTools = Effect.fnUntraced(function* (root: string) {
      const namesIn = (place: string) =>
        fs.readDirectory(paths.join(root, place)).pipe(
          Effect.map((names) => names.map((name) => paths.join(place, name))),
          Effect.orElseSucceed(() => []),
        );
      const names = [...(yield* namesIn(".")), ...(yield* namesIn(".config"))];
      const tools = TOOLS.filter(({ file }) =>
        names.some((name) => file.test(name)),
      );
      // Git also knows the folder of husky, which is in `core.hooksPath`.
      const hook = yield* gitIn(root)(HOOK);
      const hasHook = yield* fs.exists(paths.resolve(root, hook.stdout.trim()));
      return hasHook ? [...tools, GIT_HOOK] : tools;
    });

    return Effect.fn(
      function* ({ folder = ".", allFiles = false, timeoutSeconds = 180 }) {
        const top = yield* gitIn(paths.resolve(folder))(TOP);
        const root = top.stdout.trim();
        const notRun = (reason: string) =>
          ChecksNotRun.make({ folder: root, reason });
        const nothingStaged = yield* gitIn(root)(STAGED, [0, 1]);
        if (!allFiles && nothingStaged.exitCode === 0) {
          return yield* notRun("Nothing is staged. Stage your files first");
        }
        const found = yield* findTools(root);
        // A Git hook looks only at what is staged.
        const tools = found.filter((tool) => !allFiles || tool !== GIT_HOOK);
        if (tools.length === 0) {
          return yield* notRun(allFiles ? NO_FILE : `${NO_FILE}, ${NO_HOOK}`);
        }

        const before = yield* readChanges(root);
        const ran = yield* runFirst(root, tools, allFiles, timeoutSeconds);
        if (ran === null) {
          const names = new Set(tools.map(({ name }) => name));
          return yield* notRun(`Not installed: ${[...names].join(" or ")}`);
        }
        const after = yield* readChanges(root);
        const changedFiles = [...new Set([...before.keys(), ...after.keys()])]
          .filter((file) => before.get(file) !== after.get(file))
          .toSorted();
        if ("broken" in ran) {
          return yield* notRun(brokenOff(ran.broken, changedFiles, ran.text));
        }
        const { exitCode, text } = ran;
        // A hook that says nothing is fine, but a tool always names its checks.
        if (exitCode === 0 && text === "" && ran.tool !== "git-hook") {
          return yield* notRun(`${ran.tool} has no check for a commit`);
        }
        return {
          passed: exitCode === 0 && changedFiles.length === 0,
          tool: ran.tool,
          seconds: ran.seconds,
          checks: checksOf(ran),
          changedFiles: changedFiles.slice(0, MOST_FILES),
          moreChangedFiles: Math.max(0, changedFiles.length - MOST_FILES),
        };
      },
      (work, { folder = "." }) =>
        work.pipe(
          Effect.catchTag("PlatformError", ({ message }) =>
            ChecksNotRun.make({ folder, reason: message }),
          ),
        ),
    );
  }),
);
