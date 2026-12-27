/**
 * All checks of this repository, side by side. `--affected` is for a commit: it runs only the tests that
 * the changed files can break, and nothing if exactly these files passed before. GitHub runs all. This uses
 * no part of Suco, because it must also say what is wrong when Suco does not work.
 */
import { availableParallelism } from "node:os";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import {
  Config,
  Console,
  Duration,
  Effect,
  FileSystem,
  Record,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { affectedBy, setsIn } from "./affected.ts";
import { ALL, BEFORE, findSlow, Run } from "./times.ts";

const TYPECHECK = "x --bun --no-install effect-tsgo tsrs --noEmit -p";
const CHECKS = [
  ...["", ".tools", ".portable", ".build"].map(
    (config) => ["Typecheck", `${TYPECHECK} tsconfig${config}.json`] as const,
  ),
  ["Lint", "run lint"],
  // The tests start Suco very often, and the binary needs a third of the time for that.
  ["Build", "plugins/build.ts"],
] as const;
const CACHE = "node_modules/.cache/suco-check";
const TIMES = `${CACHE}/times.json`;
const HISTORY = `${CACHE}/history/runs.json`;
const PASSED = `${CACHE}/passed`;
const History = Schema.fromJsonString(Run.pipe(Schema.Array));

class ChecksFailed extends Schema.TaggedError<ChecksFailed>()("ChecksFailed", {
  reason: Schema.String,
}) {}

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const isGithub = yield* Config.Boolean("GITHUB_ACTIONS").pipe(
    Config.withDefault(false),
  );
  const isAffected = !isGithub && Bun.argv.includes("--affected");
  // Somebody works on any other computer, so half of it stays free.
  const workers = Math.ceil(availableParallelism() / (isGithub ? 1 : 2));
  yield* fs.makeDirectory(`${CACHE}/history`, { recursive: true });

  /** Run a program, and give what it printed. */
  const run = Effect.fnUntraced(
    function* (
      name: string,
      command: string,
      args: ReadonlyArray<string>,
      env: Record<string, string> = {},
    ) {
      const child = yield* spawner.spawn(
        ChildProcess.make(command, args, {
          stdin: "ignore",
          // What Git gives is on stdout only, and it can have a warning.
          stderr: command === "git" ? "inherit" : "pipe",
          env,
          extendEnv: true,
        }),
      );
      const text = yield* child.all.pipe(Stream.decodeText, Stream.mkString);
      const exitCode = yield* child.exitCode;
      return exitCode === 0
        ? text
        : yield* ChecksFailed.make({
            reason: `${name}: exit code ${exitCode}\n${text}`.trim(),
          });
    },
    Effect.scoped,
    (effect, name) =>
      // It did not start, or a signal stopped it.
      Effect.catchTag(effect, "PlatformError", ({ message }) =>
        ChecksFailed.make({ reason: `${name}: ${message}` }),
      ),
  );
  /** Run a program with Bun, and give the seconds and what it printed. */
  const time = (
    name: string,
    args: string,
    files: ReadonlyArray<string> = [],
    env?: Record<string, string>,
  ) =>
    run(name, process.execPath, [...args.split(" "), ...files], env).pipe(
      Effect.timed,
      Effect.map(([duration, text]) => ({
        seconds: Duration.toSeconds(duration),
        text,
      })),
    );
  const git = (args: string, env?: Record<string, string>) =>
    run(`git ${args}`, "git", args.split(" "), env);
  /** Files that Git gives with `-z`. Without it, some names are in quotes. */
  const filesOf = (args: string) =>
    git(args).pipe(Effect.map((text) => text.split("\0").filter(Boolean)));

  /** The hash of all files as they are now. With an index of its own, it changes nothing that is staged. */
  const readTree = Effect.gen(function* () {
    const folder = yield* fs.makeTempDirectoryScoped();
    const env = { GIT_INDEX_FILE: `${folder}/index` };
    yield* git("add --all", env);
    return (yield* git("write-tree", env)).trim();
  }).pipe(Effect.scoped);

  /** Run files of tests, and give the seconds of each. */
  const runTests = Effect.fnUntraced(function* (files: ReadonlyArray<string>) {
    const { seconds: all, text } = yield* time(
      "Tests",
      // With many at the same time, a test can wait for its turn.
      `test --parallel=${Math.min(files.length, workers)} --timeout=30000 --only-failures --timings=${TIMES} --update-timings`,
      files.map((file) => `./${file}`),
      // Without this, Bun leaves out all other tests of a file that has a `test.only`.
      { CI: "true" },
    );
    // A test that ends the program with 0 also ends all tests after it.
    if (
      !new RegExp(`^Ran .* across ${files.length} files?\\.`, "mu").test(text)
    ) {
      return yield* ChecksFailed.make({
        reason: `Tests: Bun did not finish all ${files.length} files\n${text}`,
      });
    }
    // This fails if Bun gives no time for one of them.
    const Times = Schema.Struct({
      files: Schema.Record(Schema.Literals(files), Schema.Finite),
    });
    const times = yield* fs
      .readFileString(TIMES)
      .pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Times))));
    return { [ALL]: all, ...Record.map(times.files, (ms) => ms / 1000) };
  });

  const unknown = yield* filesOf("ls-files -z --others --exclude-standard");
  if (unknown.length > 0) {
    yield* Console.log(
      `Not in Git, but the checks use them: ${unknown.join(", ")}`,
    );
  }
  const tree = yield* readTree;
  // After all tests, it is enough that the files are the same. After some of them, also what they came from.
  const base = isAffected ? (yield* git("rev-parse HEAD")).trim() : "all";
  const passed = yield* fs
    .readFileString(PASSED)
    .pipe(Effect.orElseSucceed(() => ""));
  const keyOf = (one: string) => `${tree} ${Bun.revision} ${one}\n`;
  if (isAffected && ["all", base].some((one) => passed.includes(keyOf(one)))) {
    return yield* Console.log("Exactly these files passed before.");
  }

  const [first, failures] = yield* Effect.partition(
    CHECKS,
    ([name, args]) => time(name, args),
    { concurrency: "unbounded" },
  );
  if (failures.length > 0) {
    // The four typechecks often find the same.
    const lines = failures.flatMap(({ reason }) => reason.split("\n"));
    return yield* ChecksFailed.make({
      reason: Array.from(new Set(lines)).join("\n"),
    });
  }
  yield* Console.log(
    `Typecheck, lint and build: ${Math.max(...first.map(({ seconds }) => seconds)).toFixed(1)} s`,
  );

  const files = (yield* filesOf(`ls-tree -z -r --name-only ${tree}`)).filter(
    (file) => file.endsWith(".test.ts"),
  );
  const chosen = isAffected
    ? affectedBy(
        yield* filesOf(`diff -z --name-only --no-renames HEAD ${tree}`),
        yield* Effect.forEach(files, (file) =>
          fs
            .readFileString(file)
            .pipe(Effect.map((text) => ({ file, sets: setsIn(text) }))),
        ),
      )
    : files;
  const now = yield* runTests(chosen);
  const slowest = Object.entries(now)
    .toSorted(([, a], [, b]) => b - a)
    .slice(0, 6)
    .map(([name, seconds]) => `${name} ${seconds.toFixed(1)} s`);
  yield* Console.log(
    `${chosen.length} of ${files.length} files of tests. ${slowest.join(", ")}`,
  );

  if (!isGithub) {
    // Somebody can change a file during the checks, and then nobody knows what passed.
    if ((yield* readTree) === tree) {
      yield* fs.writeFileString(PASSED, keyOf(base), { flag: "a" });
    }
    return;
  }

  // Only here, because another computer can be busy with something else.
  const before = yield* fs.readFileString(HISTORY).pipe(
    Effect.flatMap(Schema.decodeEffect(History)),
    Effect.orElseSucceed((): typeof History.Type => []),
  );
  yield* Console.log(`Runs of main to compare with: ${before.length}`);
  // The workflow keeps it only on `main`.
  yield* fs.writeFileString(
    HISTORY,
    yield* Schema.encodeEffect(History)([now, ...before].slice(0, BEFORE)),
  );
  const slow = yield* findSlow(now, before, (file) => runTests([file]));
  return slow.length === 0
    ? undefined
    : yield* ChecksFailed.make({ reason: slow.join("\n") });
}).pipe(
  Effect.catchTag("ChecksFailed", ({ reason }) =>
    Console.error(reason).pipe(
      Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
    ),
  ),
);

BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
