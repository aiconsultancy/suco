import { expect, test } from "bun:test";
import { ConfigProvider, Effect, Exit, Layer } from "effect";
import { AppConfig } from "../src/config/index.ts";

const configLayer = (env: Record<string, string>) =>
  AppConfig.layer.pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
  );

const readLogLevel = AppConfig.pipe(Effect.map((config) => config.logLevel));

test("LOG_LEVEL defaults to Warn", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* readLogLevel).toBe("Warn");
    }).pipe(Effect.provide(configLayer({}))),
  ));

test("a supplied LOG_LEVEL is used", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* readLogLevel).toBe("Debug");
    }).pipe(Effect.provide(configLayer({ LOG_LEVEL: "Debug" }))),
  ));

test("an invalid LOG_LEVEL fails startup", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const exit = yield* readLogLevel.pipe(
        Effect.provide(configLayer({ LOG_LEVEL: "loud" })),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  ));
