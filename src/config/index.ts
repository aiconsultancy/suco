import {
  Config,
  Context,
  Effect,
  Layer,
  type LogLevel,
  Option,
  type Redacted,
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
  readonly linear: {
    /** A personal API key. Without one, only the Linear abilities fail. */
    readonly apiKey: Option.Option<Redacted.Redacted>;
    readonly url: string;
  };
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
      const data = yield* Config.schema(DataSetting, "SUCO_DATA").pipe(
        Config.option,
      );
      const linear = {
        apiKey: yield* Config.Redacted("LINEAR_API_KEY").pipe(Config.option),
        url: yield* Config.String("LINEAR_API_URL").pipe(
          Config.withDefault("https://api.linear.app/graphql"),
        ),
      };
      return AppConfig.of({ logLevel, data, linear });
    }),
  );
}
