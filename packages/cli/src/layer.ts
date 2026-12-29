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
import type { TrustedRevision } from "suco/library";
import {
  localHistoryLayer,
  localStatesLayer,
  memoryHistoryLayer,
  projectNameOf,
} from "suco/local";
import {
  AbilityStates,
  StateUnavailable,
  bucketStatesLayer,
  memoryStatesLayer,
} from "suco/state";
import { catalogueFor, catalogueLayer } from "./abilities.ts";
import { AppConfig } from "./config.ts";
import { d1StatesLayer } from "./d1.ts";
import { postgresStatesLayer } from "./postgres.ts";
import { secretsLayer } from "./secrets.ts";
import { StateConfig, resolveState, type StateFlags } from "./state-config.ts";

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
export const defaultDirectory = UserDirectories.make().state("suco");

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
  StateConfig.pipe(
    Effect.map(({ data, address, name, blocked }) => {
      if (blocked) {
        return Layer.succeed(AbilityStates, {
          slot: (ability) => {
            const unavailable = StateUnavailable.make({
              ability,
              reason: `Check the project settings (${address}, ${name ?? "git origin"}) and run suco trust in your terminal`,
            });
            return { read: unavailable, modify: () => unavailable };
          },
        });
      }
      if (address !== undefined) {
        const project =
          name === undefined ? projectNameOf(".") : Effect.succeed(name);
        const remote =
          address === "postgres"
            ? postgresStatesLayer(project)
            : (address.startsWith("d1://") ? d1StatesLayer : bucketStatesLayer)(
                address,
                project,
              );
        return remote.pipe(
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ preserveEmptyStrings: true }),
            ),
          ),
        );
      }
      return Option.match(data, {
        onNone: () => localStatesLayer(defaultDirectory),
        onSome: (chosen) =>
          chosen === "memory"
            ? memoryStatesLayer
            : localStatesLayer(Effect.succeed(chosen)),
      });
    }),
  ),
);

/** What every command needs. */
export const hostLayer = Digest.layerWebCrypto.pipe(
  Layer.provideMerge(secretsLayer),
  Layer.provideMerge(BunServices.layer),
  Layer.provideMerge(loggingLayer),
);

// oxlint-disable-next-line effecttsgo/unstable-api-usage -- pinned Effect HTTP adapter
const providers = FetchHttpClient.layer.pipe(
  Layer.provideMerge(Mac.layerWebCrypto),
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);

/** The abilities. To build this runs the code of those that the user added. */
const makeApp = (flags?: StateFlags) =>
  catalogueLayer.pipe(
    Layer.provideMerge(statesLayer),
    Layer.provideMerge(
      Layer.effect(
        StateConfig,
        flags === undefined
          ? Effect.succeed(
              StateConfig.of({
                address: undefined,
                name: undefined,
                blocked: false,
                data: Option.some("memory"),
                source: "memory",
                projectSource: "git origin",
              }),
            )
          : resolveState(flags),
      ).pipe(Layer.provide(AppConfig.layer)),
    ),
    Layer.provideMerge(historyLayer),
    Layer.provide(providers),
  );

export const appFor = (flags: StateFlags) => makeApp(flags);
export const appLayer = makeApp();

/** A daemon cannot use the shell's current project as an implicit grant. */
export const daemonCatalogue = (
  project: string | undefined,
  revisions?: Map<string, TrustedRevision>,
) =>
  catalogueFor(project, revisions).pipe(
    Layer.provide(
      Layer.unwrap(
        AppConfig.pipe(
          Effect.map(({ data }) =>
            Option.match(data, {
              onNone: () => localStatesLayer(defaultDirectory, project),
              onSome: (dir) =>
                dir === "memory"
                  ? memoryStatesLayer
                  : localStatesLayer(Effect.succeed(dir), project),
            }),
          ),
        ),
      ).pipe(Layer.provide(AppConfig.layer)),
    ),
    Layer.provideMerge(historyLayer),
    Layer.provide(providers),
  );
