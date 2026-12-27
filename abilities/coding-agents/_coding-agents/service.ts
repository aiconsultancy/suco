import { Config, Duration, Effect, Option, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { type AbilitySecrets, ifSet } from "suco";
import { AgentEvent, keepWith, NOTHING, problemOf } from "./events.ts";
import { AgentNotStarted, type AgentSecrets, type AgentTask } from "./index.ts";
import { PROGRAMS, type Rights } from "./programs.ts";

/** All that an agent gets of the variables of Suco, with its own. Others can have a key in them. */
const VARIABLES = `PATH HOME USER TERM TMPDIR LANG
  LC_ALL LC_COLLATE LC_CTYPE LC_MESSAGES LC_MONETARY LC_NUMERIC LC_TIME
  XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME
  XDG_RUNTIME_DIR XDG_CONFIG_DIRS XDG_DATA_DIRS`.split(/\s+/u);
/** An agent has this variable, and gives it to the programs that it starts. */
const MARK = "SUCO_CODING_AGENT";

const readVariable = (name: string) =>
  Config.String(name).pipe(Config.withDefault(undefined), Effect.orDie);
const decodeLine = Schema.decodeResult(Schema.fromJsonString(AgentEvent));

/** Suco leaves out the lines that are longer, because no model gives such an answer. */
const LONGEST = 1_000_000;
const splitLines = Stream.mapAccum(
  () => "",
  (rest, text: string) => {
    const lines = `${rest}${text}`.split("\n");
    const last = lines.pop() ?? "";
    return [
      last.length > LONGEST ? "too long" : last,
      lines.filter((line) => line.length <= LONGEST),
    ];
  },
  { onHalt: (rest) => [rest] },
);

/** Make a function that starts an agent with a task, and gives its result. */
export const makeRunAgent = Effect.fnUntraced(function* (rights: Rights) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return Effect.fnUntraced(function* (
    { agent, folder, task, model, timeoutSeconds = 1800 }: AgentTask,
    { secrets }: { readonly secrets: AbilitySecrets<AgentSecrets> },
  ) {
    const program = PROGRAMS[agent];
    const refuse = (reason: string) => AgentNotStarted.make({ agent, reason });
    if ((yield* readVariable(MARK)) !== undefined) {
      return yield* refuse(
        "An agent that Suco started cannot start another agent. Do the work yourself",
      );
    }
    const names = [
      ...VARIABLES,
      ...program.variables,
      ...(rights === "change" ? ["SSH_AUTH_SOCK"] : []),
    ];
    const keyOf = (name: keyof AgentSecrets) =>
      secrets[name].pipe(ifSet, Effect.map(Option.getOrUndefined));
    const env = yield* Effect.all({
      ...Object.fromEntries(names.map((name) => [name, readVariable(name)])),
      ...Object.fromEntries(program.keys.map((name) => [name, keyOf(name)])),
    });
    const flags = model === undefined ? [] : [`--model=${model}`];
    const args = [...program.args[rights].split(" "), ...flags];
    const command = ChildProcess.make(agent, args, {
      forceKillAfter: "5 seconds",
      cwd: folder,
      env: {
        ...env,
        ...(rights === "read" && program.readOnlyEnv),
        [MARK]: "1",
      },
      stdin: Stream.make(new TextEncoder().encode(task)),
    });
    // Effect starts it in a process group of its own, and stops this group when the scope closes.
    const handle = yield* spawner
      .spawn(command)
      .pipe(
        Effect.mapError(({ message }) =>
          refuse(`Is ${agent} in the PATH? ${message}`),
        ),
      );
    const running = yield* handle.exitStatus.pipe(
      Effect.timeoutOption(`${timeoutSeconds} seconds`),
      Effect.timed,
      Effect.cached,
    );
    // A program that the agent left behind can keep the output open.
    const isOver = Effect.andThen(running, Effect.sleep("1 second"));
    const linesOf = (output: typeof handle.stdout) =>
      output.pipe(Stream.interruptWhen(isOver), Stream.decodeText, splitLines);
    const [[time, end], said, stderr] = yield* Effect.all(
      [
        running,
        linesOf(handle.stdout).pipe(
          Stream.filterMap(decodeLine),
          Stream.runFold(() => NOTHING, keepWith(program.read)),
        ),
        linesOf(handle.stderr).pipe(Stream.takeRight(20), Stream.runCollect),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.orDie);

    const problem = problemOf(Option.getOrUndefined(end), said, stderr);
    return {
      ok: problem === undefined,
      answer: said.answer,
      ...(problem && { problem }),
      seconds: Math.round(Duration.toSeconds(time)),
      ...(said.session && { session: said.session }),
    };
  }, Effect.scoped);
});
