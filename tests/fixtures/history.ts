import { fileURLToPath } from "node:url";
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { loggingLayer } from "../../src/app/layer.ts";
import { localRunsLayer, RunLog } from "../../src/runs/index.ts";

export const historyIn = (directory: string, maxBytes = 10_000_000) =>
  RunLog.layer.pipe(
    Layer.provide(localRunsLayer(directory, maxBytes)),
    Layer.provide(SecureRandom.layerWebCrypto),
    Layer.provide(BunServices.layer),
  );

/**
 * Record composite runs of `name` in a process of its own. It prints a line when
 * they are done, and then writes the rest of their history. With no `runs`, it
 * prints a line and starts one that never ends.
 */
export const recordInProcess = (directory: string, name: string, runs = 5) =>
  Bun.spawn(
    ["bun", fileURLToPath(import.meta.url), directory, name, String(runs)],
    { stdout: "pipe", stderr: "pipe" },
  );

const [, , directory, name, runs] = process.argv;
if (import.meta.main && directory !== undefined && name !== undefined) {
  BunRuntime.runMain(
    Effect.gen(function* () {
      const log = yield* RunLog;
      if (Number(runs) === 0) {
        return yield* log.record(
          name,
          Console.log("started").pipe(Effect.andThen(Effect.never)),
        );
      }
      yield* Effect.replicateEffect(
        log.record(name, log.record("shared", Effect.void)),
        Number(runs),
      );
      yield* Console.log("done");
    }).pipe(
      Effect.provide(
        historyIn(directory).pipe(Layer.provideMerge(loggingLayer)),
      ),
    ),
  );
}
