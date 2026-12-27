// oxlint-disable effecttsgo/unstable-api-usage -- the command is made with effect/cli and effect/process, and the Effect version is pinned
import { expect } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  Cause,
  Clock,
  ConfigProvider,
  Console,
  Duration,
  Effect,
  Exit,
  Layer,
  Stdio,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { cli } from "../../packages/cli/src/cli.ts";
import { hostLayer } from "../../packages/cli/src/layer.ts";

const MAIN = fileURLToPath(
  new URL("../../packages/cli/src/main.ts", import.meta.url),
);

// Bun reads this for each request, also in `here`. A proxy of the user must not get those of a test.
process.env["NO_PROXY"] = "*";

type Variables = Readonly<Record<string, string | undefined>>;
interface Around {
  /** The folder that the command runs in. It is the home folder too, if `env` has no other. */
  readonly folder: string;
  /** More variables for the command, and for the programs that it starts. */
  readonly env?: Variables;
  /** Only for `here`: how many times faster the time goes. All that waits keeps its order. */
  readonly speed?: number;
}
type Suco = (
  args: ReadonlyArray<string>,
  around: Around,
) => Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}>;

/** The command gets no other variable of the test, and keeps no history on the disk. */
const variablesOf = ({ folder, env }: Around) =>
  Object.fromEntries(
    Object.entries({
      PATH: process.env["PATH"],
      HOME: folder,
      SUCO_DATA: "memory",
      ...env,
    }).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  );

/**
 * Start the program `suco`, as an agent does. Only this shows that it ends, so that nothing stays
 * open, and what a signal does to it.
 */
export const asProgram: Suco = async (args, around) => {
  const child = Bun.spawn([process.execPath, MAIN, ...args], {
    cwd: around.folder,
    env: variablesOf(around),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
};

const argsLayer = (args: ReadonlyArray<string>) =>
  Stdio.Stdio.pipe(
    Effect.map((real) => ({ ...real, args: Effect.succeed(args) })),
    Layer.effect(Stdio.Stdio),
  );

/** The programs start as always, but with these variables and not with those of the test. */
const programsLayer = (env: Variables) =>
  ChildProcessSpawner.ChildProcessSpawner.pipe(
    Effect.map((real) =>
      ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand") {
          return Effect.die("This fixture knows no programs with a pipe");
        }
        const { env: own, extendEnv = false, ...options } = command.options;
        const all = own === undefined || extendEnv ? { ...env, ...own } : own;
        return real.spawn(
          ChildProcess.make(command.command, command.args, {
            ...options,
            env: all,
          }),
        );
      }),
    ),
    Layer.effect(ChildProcessSpawner.ChildProcessSpawner),
  );

const clockLayer = (speed: number) =>
  Clock.Clock.pipe(
    Effect.map((real) => {
      const start = BigInt(real.currentTimeMillisUnsafe()) * 1_000_000n;
      const first = real.monotonicTimeNanosUnsafe();
      const elapsed = () =>
        (real.monotonicTimeNanosUnsafe() - first) * BigInt(speed);
      const nanos = () => start + elapsed();
      const millis = () => Number(nanos() / 1_000_000n);
      return {
        currentTimeMillisUnsafe: millis,
        currentTimeMillis: Effect.sync(millis),
        currentTimeNanosUnsafe: nanos,
        currentTimeNanos: Effect.sync(nanos),
        monotonicTimeNanosUnsafe: elapsed,
        monotonicTimeNanos: Effect.sync(elapsed),
        sleep: (duration: Duration.Duration) =>
          real.sleep(Duration.millis(Duration.toMillis(duration) / speed)),
      };
    }),
    Layer.effect(Clock.Clock),
  );

/** How many commands run here now. All are in the same folder, because a process has only one. */
let running = 0;
let before = "";
let current = "";
const enter = (folder: string) => {
  if (running === 0) {
    before = process.cwd();
    process.chdir(folder);
    current = folder;
  } else if (current !== folder) {
    throw new Error("Another command runs here in another folder");
  }
  running += 1;
};
const leave = () => {
  running -= 1;
  if (running === 0) {
    process.chdir(before);
  }
};

/**
 * Run the same command in the process of the test. It goes through the same parts as the program:
 * its flags, the abilities in the folder of the user, the secrets, the history, and the errors as
 * JSON. It needs about 10 ms, and a program needs about 300.
 */
export const here: Suco = async (args, around) => {
  const { folder, speed = 1 } = around;
  const env = variablesOf(around);
  let stdout = "";
  let stderr = "";
  const console: Console.Console = {
    ...globalThis.console,
    log: (...texts) => {
      stdout += `${texts.join(" ")}\n`;
    },
    error: (...texts) => {
      stderr += `${texts.join(" ")}\n`;
    },
  };
  enter(folder);
  try {
    const exit = await cli.pipe(
      Effect.provide(
        Layer.mergeAll(argsLayer(args), programsLayer(env)).pipe(
          Layer.provideMerge(hostLayer),
          Layer.provideMerge(clockLayer(speed)),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
        ),
      ),
      Effect.provideService(Console.Console, console),
      Effect.runPromiseExit,
    );
    if (Exit.isFailure(exit) && stderr === "") {
      throw Cause.squash(exit.cause);
    }
    return { exitCode: Exit.isSuccess(exit) ? 0 : 1, stdout, stderr };
  } finally {
    leave();
  }
};

/**
 * Run an ability, and give its output or its error. It must print nothing else. Only an error has a
 * `_tag`, so a test that expects an output also finds a wrong exit code.
 */
export const runAbility = async (
  name: string,
  input: unknown,
  around: Around,
  suco = here,
) => {
  const { exitCode, stdout, stderr } = await suco(
    ["run", name, "--input", JSON.stringify(input)],
    around,
  );
  const [text, more] = exitCode === 0 ? [stdout, stderr] : [stderr, stdout];
  let output: unknown;
  try {
    output = JSON.parse(more === "" ? text : "");
  } catch {
    throw new Error(`${name} printed more than its answer: ${text}${more}`);
  }
  if (exitCode !== 0) {
    expect(output).toHaveProperty("_tag");
  }
  return { exitCode, text, output };
};
