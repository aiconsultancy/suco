import { fileURLToPath } from "node:url";
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Layer, Logger, Option } from "effect";
import { AbilityStates } from "suco/state";
import { localStatesLayer } from "../../src/index.ts";

/**
 * Add one to a number that `ability` remembers, `times` times, in a process of its own. It prints a
 * line each time that a change starts, and one at the end, with its error. With `until`, a change
 * does not end before this file is there.
 */
export const countInProcess = (
  directory: string,
  ability: string,
  times: number,
  until = "",
) =>
  Bun.spawn(
    [
      "bun",
      fileURLToPath(import.meta.url),
      directory,
      ability,
      String(times),
      until,
    ],
    { cwd: directory, stdout: "pipe", stderr: "inherit" },
  );

const [, , directory, ability, times, until] = process.argv;
if (import.meta.main && directory !== undefined && ability !== undefined) {
  BunRuntime.runMain(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { slot } = yield* AbilityStates;
      const isThere = until ? fs.exists(until) : Effect.succeed(true);
      yield* slot(ability, "project")
        .modify(
          Effect.fnUntraced(function* (stored) {
            yield* Console.log("change");
            yield* Effect.sleep("1 millis").pipe(
              Effect.andThen(isThere),
              Effect.repeat({ until: (there) => there }),
              Effect.orDie,
            );
            const before = Number(Option.getOrElse(stored, () => 0));
            return [undefined, Option.some(before + 1)] as const;
          }),
        )
        .pipe(
          Effect.replicateEffect(Number(times)),
          Effect.match({
            onSuccess: () => "done",
            onFailure: ({ reason }) => reason,
          }),
          Effect.flatMap(Console.log),
        );
    }).pipe(
      Effect.provide(
        localStatesLayer(Effect.succeed(directory)).pipe(
          Layer.provideMerge(BunServices.layer),
          Layer.provideMerge(Layer.succeed(Logger.LogToStderr, true)),
        ),
      ),
    ),
  );
}
