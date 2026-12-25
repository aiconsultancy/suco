import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { makeRun } from "suco/commands";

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
