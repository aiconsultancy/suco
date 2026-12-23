import * as Domain from "@alchemy.run/domain";
import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Layer, Logger, Option, References } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { UserDirectories } from "effect/persistence";
import { AppConfig } from "../config/index.ts";
import { Linear } from "../linear/index.ts";
import { RunLog, runsModelLayer } from "../runs/index.ts";
import { localStatesLayer, memoryStatesLayer } from "../state/index.ts";
import { localPlatformLayer } from "../storage/index.ts";
import { catalogueLayer } from "./abilities.ts";

/** Stdout carries results and MCP messages, so logs go to stderr. */
export const loggingLayer = Layer.mergeAll(
  Layer.effect(
    References.MinimumLogLevel,
    AppConfig.pipe(Effect.map((config) => config.logLevel)),
  ),
  Layer.succeed(Logger.LogToStderr, true),
).pipe(Layer.provide(AppConfig.layer));

/** Run history is worth keeping, but not without a limit: about 13,000 runs. */
const HISTORY_BYTES = 100_000_000;

/** Runs have no sagas, so the workflow engine that Domain needs can be empty. */
const historyIn = (directory: string) =>
  localPlatformLayer({
    directory,
    name: "history",
    maxBytes: HISTORY_BYTES,
  }).pipe(Layer.provideMerge(Domain.InMemory));

// oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the state directory of each OS, and the Effect version is pinned
const defaultDirectory = UserDirectories.make().state("suco");

/** Where runs live. Only a directory that the user chose must be usable. */
const runsPlatformLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { data } = yield* AppConfig;
    if (Option.isSome(data)) {
      return data.value === "memory" ? Domain.InMemory : historyIn(data.value);
    }
    return defaultDirectory.pipe(
      Effect.map(historyIn),
      Layer.unwrap,
      Layer.catch((error) =>
        Layer.unwrap(
          Effect.logWarning(
            "Run history is not kept. Set SUCO_DATA to a directory, or to `memory` to accept this.",
            error.message,
          ).pipe(Effect.as(Domain.InMemory)),
        ),
      ),
    );
  }),
).pipe(Layer.provide(AppConfig.layer));

const runsHostLayer = runsModelLayer.pipe(Layer.provide(runsPlatformLayer));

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
  Layer.provideMerge(BunServices.layer),
  Layer.provideMerge(loggingLayer),
);

/** The abilities. To build this runs the code of those that the user added. */
export const appLayer = catalogueLayer.pipe(
  Layer.provideMerge(statesLayer),
  Layer.provide(RunLog.layer),
  Layer.provide(
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
    Linear.layer.pipe(Layer.provide([AppConfig.layer, FetchHttpClient.layer])),
  ),
  Layer.provideMerge(runsHostLayer),
  Layer.provide(SecureRandom.layerWebCrypto),
);
