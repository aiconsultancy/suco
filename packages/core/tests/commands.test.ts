import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, Option } from "effect";
import { makeExecute, makeRun } from "suco/commands";

const failed = (command: string, reason: string) => ({
  command,
  reason: expect.stringContaining(reason),
});

test.each<[string, readonly [string, ...ReadonlyArray<string>], unknown]>([
  ["what it prints", ["echo", "a  b"], "a  b\n"],
  ["no input for it", ["cat"], ""],
  [
    "both outputs of one that fails",
    ["sh", "-c", "echo out; echo err >&2; exit 3"],
    failed("sh -c echo out; echo err >&2; exit 3", "err\n\nout"),
  ],
  ["its code if it prints nothing", ["false"], failed("false", "Exit code 1")],
  [
    "the signal that stopped it, and what it said before",
    ["sh", "-c", "echo bad >&2; kill -SEGV $$"],
    failed("sh -c echo bad >&2; kill -SEGV $$", "Stopped by SIGSEGV\nbad"),
  ],
  [
    "that there is no such program",
    ["no-such-program", "x"],
    failed("no-such-program x", "NotFound"),
  ],
])("a command gives %s", (_, [program, ...args], expected) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const run = yield* makeRun;
      const result = yield* run(program, ...args).pipe(
        Effect.catchTag("CommandFailed", ({ command, reason }) =>
          Effect.succeed({ command, reason }),
        ),
      );
      expect<unknown>(result).toEqual(expected);
    }).pipe(Effect.provide(BunServices.layer)),
  ),
);

test("makeExecute gives stdin, a folder and variables to a program, and all that it did", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const execute = yield* makeExecute;
      const script =
        "pwd; cat; echo $MORE ${HOME:+and the others} ${USER-without this one}; echo bad >&2; exit 3";
      const ended = yield* execute("sh", ["-c", script], {
        stdin: "a é",
        folder: "/",
        env: { MORE: "b", USER: undefined },
      });
      expect(ended).toEqual({
        exitCode: 3,
        // It still has the variables of this process.
        stdout: "/\na éb and the others without this one\n",
        stderr: "bad\n",
      });
      // It ends without a look at its stdin.
      const large = { stdin: "x".repeat(1_000_000) };
      expect(yield* execute("true", [], large)).toMatchObject({ exitCode: 0 });
      const failure = yield* Effect.flip(execute("no-such-program", ["x"]));
      expect(failure.command).toBe("no-such-program x");
      const late = execute("sleep", ["20"]).pipe(
        Effect.timeoutOption("50 millis"),
      );
      expect(Option.isNone(yield* late)).toBe(true);
    }).pipe(Effect.provide(BunServices.layer)),
  ));
