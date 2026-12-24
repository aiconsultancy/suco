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
  readonly linear: {
    readonly url: string;
  };
  readonly subspace: {
    /** Only for a token of the user. The helper of Subspace knows its own. */
    readonly url: string;
    /** Where Subspace keeps its helper, if this is not `~/.subspace`. */
    readonly home: Option.Option<string>;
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
        url: yield* Config.String("LINEAR_API_URL").pipe(
          Config.withDefault("https://api.linear.app/graphql"),
        ),
      };
      const subspace = {
        url: yield* Config.String("SUBSPACE_API_URL").pipe(
          Config.withDefault("http://127.0.0.1:3000"),
        ),
        home: yield* Config.String("SUBSPACE_HOME").pipe(Config.option),
      };
      return AppConfig.of({ logLevel, data, linear, subspace });
    }),
  );
}
