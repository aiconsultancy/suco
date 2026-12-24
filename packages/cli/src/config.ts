import {
  Config,
  Context,
  Effect,
  Layer,
  type LogLevel,
  Option,
  Schema,
} from "effect";

/** `memory` keeps nothing. A relative path would depend on the caller. */
const DataSetting = Schema.String.check(
  Schema.isPattern(/^(memory|\/.*|[A-Za-z]:[\\/].*)$/u, {
    message: "Expected `memory` or an absolute path",
  }),
);

export interface AppConfigContract {
  readonly logLevel: LogLevel.LogLevel;
  /** `memory`, an absolute path, or none for the user's state directory. */
  readonly data: Option.Option<string>;
}

export class AppConfig extends Context.Service<AppConfig, AppConfigContract>()(
  "suco/packages/cli/src/config/AppConfig",
) {
  static readonly layer = Layer.effect(
    AppConfig,
    Effect.gen(function* () {
      const logLevel = yield* Config.LogLevel("LOG_LEVEL").pipe(
        Config.withDefault("Warn"),
      );
      const data = yield* Config.schema(DataSetting, "SUCO_DATA").pipe(
        Config.option,
      );
      return AppConfig.of({ logLevel, data });
    }),
  );
}
