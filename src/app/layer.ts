import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Layer, Logger, Option, References } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { UserDirectories } from "effect/persistence";
import { AppConfig } from "../config/index.ts";
import { Linear } from "../linear/index.ts";
import { localRunsLayer, memoryRunsLayer, RunLog } from "../runs/index.ts";
import { localStatesLayer, memoryStatesLayer } from "../state/index.ts";
import { Subspace } from "../subspace/index.ts";
import { catalogueLayer } from "./abilities.ts";
import { secretsLayer } from "./secrets.ts";

/** Stdout carries results and MCP messages, so logs go to stderr. */
export const loggingLayer = Layer.mergeAll(
  Layer.effect(
    References.MinimumLogLevel,
    AppConfig.pipe(Effect.map((config) => config.logLevel)),
  ),
  Layer.succeed(Logger.LogToStderr, true),
).pipe(Layer.provide(AppConfig.layer));

/** Run history is worth keeping, but not without a limit: about 70,000 runs. */
const HISTORY_BYTES = 20_000_000;

const historyIn = (directory: string) =>
  localRunsLayer(directory, HISTORY_BYTES);
const historyInMemory = memoryRunsLayer(HISTORY_BYTES);

// oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the state directory of each OS, and the Effect version is pinned
const defaultDirectory = UserDirectories.make().state("suco");

/** Where runs live. Only a directory that the user chose must be usable. */
const runStoreLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { data } = yield* AppConfig;
    if (Option.isSome(data)) {
      return data.value === "memory" ? historyInMemory : historyIn(data.value);
    }
    return defaultDirectory.pipe(
      Effect.map(historyIn),
      Layer.unwrap,
      Layer.catch((error) =>
        Layer.unwrap(
          Effect.logWarning(
            "Run history is not kept. Set SUCO_DATA to a directory, or to `memory` to accept this.",
            error.message,
          ).pipe(Effect.as(historyInMemory)),
        ),
      ),
    );
  }),
).pipe(Layer.provide(AppConfig.layer));

/** Where abilities keep their state. Lost state is an error, not a warning. */
const statesLayer = Layer.unwrap(
  AppConfig.pipe(
    Effect.map(({ data }) =>
      Option.match(data, {
        onNone: () => localStatesLayer(defaultDirectory),
        onSome: (chosen) =>
          chosen === "memory"
            ? memoryStatesLayer
            : localStatesLayer(Effect.succeed(chosen)),
      }),
    ),
  ),
).pipe(Layer.provide(AppConfig.layer));

/** What every command needs. */
export const hostLayer = Digest.layerWebCrypto.pipe(
  Layer.provideMerge(secretsLayer),
  Layer.provideMerge(BunServices.layer),
  Layer.provideMerge(loggingLayer),
);

/** The abilities. To build this runs the code of those that the user added. */
export const appLayer = catalogueLayer.pipe(
  Layer.provideMerge(statesLayer),
  Layer.provide(RunLog.layer.pipe(Layer.provide(runStoreLayer))),
  Layer.provide(
    Layer.mergeAll(Linear.layer, Subspace.layer).pipe(
      Layer.provide(AppConfig.layer),
    ),
  ),
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(SecureRandom.layerWebCrypto),
);
