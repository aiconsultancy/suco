import { Config, Context, Effect, Layer, Option, Schema } from "effect";
import { BucketAddress, ProjectName } from "suco/state";

/** `memory` keeps nothing. A relative path would depend on the caller. */
const DataSetting = Schema.String.check(
  Schema.isPattern(/^(memory|\/.*|[A-Za-z]:[\\/].*)$/u, {
    message: "Expected `memory` or an absolute path",
  }),
);

const settings = Effect.all({
  logLevel: Config.LogLevel("LOG_LEVEL").pipe(Config.withDefault("Warn")),
  /** `memory`, an absolute path, or none for the user's state directory. */
  data: Config.schema(DataSetting, "SUCO_DATA").pipe(Config.option),
  /** Where several computers share the state and the kept results. */
  state: Config.schema(BucketAddress, "SUCO_STATE").pipe(Config.option),
}).pipe(
  Effect.flatMap((base) => {
    const project = Option.isSome(base.state)
      ? Config.schema(ProjectName, "SUCO_PROJECT").pipe(Config.option)
      : Effect.succeed(Option.none<string>());
    return Effect.map(project, (name) => ({ ...base, project: name }));
  }),
);

export class AppConfig extends Context.Service<
  AppConfig,
  Effect.Success<typeof settings>
>()("suco/packages/cli/src/config/AppConfig") {
  static readonly layer = Layer.effect(AppConfig, settings);
}
