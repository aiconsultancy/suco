import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class CommandFailed extends Schema.TaggedError<CommandFailed>()(
  "CommandFailed",
  { command: Schema.String, reason: Schema.String },
) {}

const failedAs =
  (command: string, args: ReadonlyArray<string>) => (reason: string) =>
    CommandFailed.make({ command: [command, ...args].join(" "), reason });

/** What a program did. */
export interface Ended {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Make a function that runs a program to its end, whatever its exit code is. It fails only if the
 * program did not start, or if a signal stopped it, as after a crash. There is no shell, so each
 * argument stays as it is. Other users of the computer can see the arguments, but not the `stdin`.
 * The program has the variables of Suco, and `env` can change them, or take one out with `undefined`.
 * An interrupt, as of `Effect.timeout`, asks the program to stop and waits until it has, because a
 * hard stop could leave half of its work.
 */
export const makeExecute = Effect.map(
  ChildProcessSpawner.ChildProcessSpawner,
  (spawner) =>
    (
      command: string,
      args: ReadonlyArray<string>,
      {
        stdin,
        folder,
        env,
      }: {
        readonly stdin?: string;
        readonly folder?: string;
        readonly env?: Readonly<Record<string, string | undefined>>;
      } = {},
    ): Effect.Effect<Ended, CommandFailed> =>
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, args, {
            stdin:
              stdin === undefined
                ? "ignore"
                : Stream.make(new TextEncoder().encode(stdin)),
            ...(folder === undefined ? {} : { cwd: folder }),
            ...(env === undefined ? {} : { env, extendEnv: true }),
          }),
        );
        const { status, stdout, stderr } = yield* Effect.all(
          {
            stdout: handle.stdout.pipe(Stream.decodeText, Stream.mkString),
            stderr: handle.stderr.pipe(Stream.decodeText, Stream.mkString),
            status: handle.exitStatus,
          },
          { concurrency: "unbounded" },
        );
        return status._tag === "Exited"
          ? { exitCode: status.code, stdout, stderr }
          : yield* failedAs(
              command,
              args,
            )(`Stopped by ${status.signal}\n${stderr}`.trim());
      }).pipe(
        Effect.catchTag("PlatformError", ({ message }) =>
          failedAs(command, args)(message),
        ),
        Effect.scoped,
      ),
);

/**
 * Make a function that runs a program and gives what it prints. There is no shell, so
 * each argument stays as it is. Make it before you return the handler of an ability.
 */
export const makeRun = Effect.map(
  makeExecute,
  (execute) =>
    (command: string, ...args: ReadonlyArray<string>) =>
      execute(command, args).pipe(
        Effect.flatMap(({ exitCode, stdout, stderr }) =>
          // TypeScript prints its errors on stdout.
          exitCode === 0
            ? Effect.succeed(stdout)
            : failedAs(
                command,
                args,
              )(
                `${stderr}\n${stdout}`.trim() ||
                  `Exit code ${String(exitCode)}`,
              ),
        ),
      ),
);
