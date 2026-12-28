import { Config, Context, Effect, Layer, Schema } from "effect";

/** `memory` keeps nothing. A relative path would depend on the caller. */
const DataSetting = Schema.String.check(
  Schema.isPattern(/^(memory|\/.*|[A-Za-z]:[\\/].*)$/u, {
    message: "Expected `memory` or an absolute path",
  }),
);

export const postgresUrl = Config.Redacted("SUCO_STATE_POSTGRES_URL");
export const stateEnvironment = Config.all({
  state: Config.String("SUCO_STATE").pipe(Config.option),
  project: Config.String("SUCO_PROJECT").pipe(Config.option),
});
const settings = Effect.all({
  logLevel: Config.LogLevel("LOG_LEVEL").pipe(Config.withDefault("Warn")),
  /** `memory`, an absolute path, or none for the user's state directory. */
  data: Config.schema(DataSetting, "SUCO_DATA").pipe(Config.option),
});

export class AppConfig extends Context.Service<
  AppConfig,
  Effect.Success<typeof settings>
>()("suco/packages/cli/src/config/AppConfig") {
  static readonly layer = Layer.effect(AppConfig, settings);
}
