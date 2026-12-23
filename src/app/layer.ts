import * as Domain from "@alchemy.run/domain";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer, Logger, References } from "effect";
import { SecureRandom } from "effect/crypto";
import { AppConfig } from "../config/index.ts";
import { RunLog, runsModelLayer } from "../runs/index.ts";
import { catalogueLayer } from "./abilities.ts";

/** Stdout carries results and MCP messages, so logs go to stderr. */
export const loggingLayer = Layer.mergeAll(
  Layer.effect(
    References.MinimumLogLevel,
    AppConfig.pipe(Effect.map((config) => config.logLevel)),
  ),
  Layer.succeed(Logger.LogToStderr, true),
).pipe(Layer.provide(AppConfig.layer));

// greybeard: run history lives in this process and is lost on exit. Domain's
// durable hosts need a server, so a local file needs a host of our own.
const runsHostLayer = runsModelLayer.pipe(Layer.provide(Domain.InMemory));

export const appLayer = catalogueLayer.pipe(
  Layer.provide(RunLog.layer),
  Layer.provideMerge(runsHostLayer),
  Layer.provide(SecureRandom.layerWebCrypto),
  Layer.provideMerge(BunServices.layer),
  Layer.provideMerge(loggingLayer),
);
