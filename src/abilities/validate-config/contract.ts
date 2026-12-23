import { Schema } from "effect";
import { Ability } from "../../ability/index.ts";

export class ConfigUnreadable extends Schema.TaggedError<ConfigUnreadable>()(
  "ConfigUnreadable",
  { path: Schema.String, reason: Schema.String },
) {}

export class ConfigInvalid extends Schema.TaggedError<ConfigInvalid>()(
  "ConfigInvalid",
  { path: Schema.String, issue: Schema.String },
) {}

export class UnsupportedJsonSchema extends Schema.TaggedError<UnsupportedJsonSchema>()(
  "UnsupportedJsonSchema",
  { issue: Schema.String },
) {}

export class ValidateConfig extends Ability("validate-config", {
  description:
    "Read a YAML or JSON file, check it against a JSON Schema (draft 2020-12), and return its contents.",
  effect: "reads",
  input: { path: Schema.NonEmptyString, jsonSchema: Schema.JsonObject },
  output: { config: Schema.Json },
  errors: [ConfigUnreadable, ConfigInvalid, UnsupportedJsonSchema],
}) {}
