import * as BunServices from "@effect/platform-bun/BunServices";
import {
  ConfigProvider,
  Effect,
  Layer,
  Logger,
  Option,
  References,
} from "effect";
import { Digest, Mac, SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { UserDirectories } from "effect/persistence";
import {
  localHistoryLayer,
  localStatesLayer,
  memoryHistoryLayer,
  projectNameOf,
} from "suco/local";
import { bucketStatesLayer, memoryStatesLayer } from "suco/state";
import { catalogueLayer } from "./abilities.ts";
import { AppConfig } from "./config.ts";
import { secretsLayer } from "./secrets.ts";

/** Stdout carries results and MCP messages, so logs go to stderr. */
export const loggingLayer = Layer.mergeAll(
  Layer.effect(
    References.MinimumLogLevel,
    AppConfig.pipe(Effect.map((config) => config.logLevel)),
  ),
  Layer.succeed(Logger.LogToStderr, true),
).pipe(Layer.provide(AppConfig.layer));

/** The history has a limit. This is enough for about 70,000 runs. */
const HISTORY_BYTES = 20_000_000;

const historyIn = (directory: string) =>
  localHistoryLayer(directory, HISTORY_BYTES);
const historyInMemory = memoryHistoryLayer(HISTORY_BYTES);

// oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the state directory of each OS, and the Effect version is pinned
const defaultDirectory = UserDirectories.make().state("suco");

/**
 * Where Suco keeps the runs. If it cannot use a directory that the user chose, it stops. If it
 * cannot use its own, it gives a warning, and keeps them in memory.
 */
const historyLayer = Layer.unwrap(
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

/**
 * Where abilities keep their state. A problem here is an error and not only a warning, because the
 * state would be lost.
 */
const statesLayer = Layer.unwrap(
  AppConfig.pipe(
    Effect.map(({ data, state, project }) =>
      Option.match(state, {
        onSome: (address) =>
          bucketStatesLayer(
            address,
            Effect.fromOption(project).pipe(
              Effect.catch(() => projectNameOf(".")),
            ),
          ).pipe(
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromEnv({ preserveEmptyStrings: true }),
              ),
            ),
          ),
        onNone: () =>
          Option.match(data, {
            onNone: () => localStatesLayer(defaultDirectory),
            onSome: (chosen) =>
              chosen === "memory"
                ? memoryStatesLayer
                : localStatesLayer(Effect.succeed(chosen)),
          }),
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
  Layer.provideMerge(historyLayer),
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(Mac.layerWebCrypto),
  Layer.provide(SecureRandom.layerWebCrypto),
);
