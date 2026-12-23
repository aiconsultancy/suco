import { Config, Context, Effect, Layer, type LogLevel } from "effect";

export interface AppConfigContract {
  readonly logLevel: LogLevel.LogLevel;
}

export class AppConfig extends Context.Service<AppConfig, AppConfigContract>()(
  "suco/config/AppConfig",
) {
  static readonly layer = Layer.effect(
    AppConfig,
    Effect.gen(function* () {
      const logLevel = yield* Config.LogLevel("LOG_LEVEL").pipe(
        Config.withDefault("Warn"),
      );
      return AppConfig.of({ logLevel });
    }),
  );
}
