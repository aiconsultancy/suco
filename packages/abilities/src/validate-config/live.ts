import {
  Effect,
  FileSystem,
  JsonSchema,
  Schema,
  SchemaRepresentation,
} from "effect";
import { Yaml } from "effect/encoding";
import {
  ConfigInvalid,
  ConfigUnreadable,
  UnsupportedJsonSchema,
  ValidateConfig,
} from "./contract.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.Json);

export const ValidateConfigLive = ValidateConfig.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    return Effect.fn(function* ({ path, jsonSchema }) {
      const schema = yield* Effect.try({
        try: () =>
          SchemaRepresentation.fromJsonSchemaDocument(
            JsonSchema.fromSchemaDraft2020_12(jsonSchema),
            // The caller already runs code as this user, so its patterns are trusted.
            { patterns: "apply" },
          ),
        catch: (cause) => UnsupportedJsonSchema.make({ issue: String(cause) }),
      });

      const text = yield* fs
        .readFileString(path)
        .pipe(
          Effect.mapError((cause) =>
            ConfigUnreadable.make({ path, reason: cause.reason._tag }),
          ),
        );
      // YAML 1.2 contains JSON, so one parser reads both formats.
      const config = yield* Effect.fromResult(Yaml.parse(text)).pipe(
        Effect.flatMap(decodeJson),
        Effect.mapError((cause) =>
          ConfigInvalid.make({ path, issue: cause.message }),
        ),
      );
      yield* Schema.decodeEffect(Schema.toType(schema))(config, {
        onExcessProperty: "error",
      }).pipe(
        Effect.mapError((cause) =>
          ConfigInvalid.make({ path, issue: cause.message }),
        ),
      );
      return { config };
    });
  }),
);
