import { fileURLToPath } from "node:url";
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Layer, Option } from "effect";
import { AbilityStates } from "suco/state";
import { localStatesLayer } from "../../src/index.ts";

/** Add 1 to the state of the ability `counter`, `times` times. */
const count = (times: number) =>
  Effect.gen(function* () {
    const states = yield* AbilityStates;
    const { modify } = states.slot("counter", "user");
    yield* Effect.replicateEffect(
      modify((stored) =>
        Effect.succeed([
          undefined,
          Option.some(Number(Option.getOrElse(stored, () => 0)) + 1),
        ]),
      ),
      times,
    );
  });

/** Count in a process of its own. */
export const countInProcess = (directory: string, times: number) =>
  Bun.spawn(["bun", fileURLToPath(import.meta.url), directory, String(times)], {
    stdout: "pipe",
    stderr: "pipe",
  });

const [, , directory, times] = process.argv;
if (import.meta.main && directory !== undefined) {
  BunRuntime.runMain(
    count(Number(times)).pipe(
      Effect.provide(
        localStatesLayer(Effect.succeed(directory)).pipe(
          Layer.provide(BunServices.layer),
        ),
      ),
    ),
  );
}
