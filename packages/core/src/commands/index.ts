import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class CommandFailed extends Schema.TaggedError<CommandFailed>()(
  "CommandFailed",
  { command: Schema.String, reason: Schema.String },
) {}

/**
 * Make a function that runs a program and gives what it prints. There is no shell, so
 * each argument stays as it is. Make it before you return the handler of an ability.
 */
export const makeRun = Effect.map(
  ChildProcessSpawner.ChildProcessSpawner,
  (spawner) =>
    (command: string, ...args: ReadonlyArray<string>) => {
      const failed = (reason: string) =>
        CommandFailed.make({ command: [command, ...args].join(" "), reason });
      return Effect.gen(function* () {
        const { stdout, stderr, exitCode } = yield* spawner.spawn(
          ChildProcess.make(command, args, { stdin: "ignore" }),
        );
        const [output, problem, code] = yield* Effect.all(
          [
            stdout.pipe(Stream.decodeText, Stream.mkString),
            stderr.pipe(Stream.decodeText, Stream.mkString),
            exitCode,
          ],
          { concurrency: "unbounded" },
        );
        // TypeScript prints its errors on stdout.
        return code === 0
          ? output
          : yield* failed(
              `${problem}\n${output}`.trim() || `Exit code ${String(code)}`,
            );
      }).pipe(
        Effect.catchTag("PlatformError", ({ message }) => failed(message)),
        Effect.scoped,
      );
    },
);
