import { type JsonSchema, Result, Schema, SchemaRepresentation } from "effect";
import type { InputType, Workflow } from "../schemas.ts";
import { codecOf, type JsonCodec, shortly, typed } from "./types.ts";
import type { Report } from "./typing.ts";

/** In JSON Schema, an object can have more fields, if nothing forbids it. */
const closed = ({
  items,
  properties,
  ...type
}: InputType): JsonSchema.JsonSchema => ({
  ...type,
  ...(items && { items: closed(items) }),
  ...(properties && {
    additionalProperties: false,
    properties: Object.fromEntries(
      Object.entries(properties).map(([name, field]) => [name, closed(field)]),
    ),
  }),
});

const schemaOf = (type: InputType) =>
  Result.try({
    // It throws for a pattern that is not correct.
    try: () =>
      SchemaRepresentation.fromJsonSchemaDocument(
        { dialect: "draft-2020-12", schema: closed(type), definitions: {} },
        { patterns: "apply" },
      ),
    catch: String,
  });

export const checkInput = (input: Workflow["input"], report: Report) => {
  /** As a caller gives them. One with a default can be missing. */
  const fields: Record<string, JsonCodec> = {};
  /** As the steps see them. */
  const known: Record<string, JsonCodec> = {};
  const defaults: Record<string, Schema.Json> = {};
  for (const [name, type] of Object.entries(input ?? {})) {
    const schema = schemaOf(type);
    if (Result.isFailure(schema)) {
      report(`input.${name}`, schema.failure);
      continue;
    }
    const { ast } = schema.success;
    known[name] = codecOf(typed(ast));
    fields[name] = codecOf(typed(ast, type.default !== undefined));
    if (type.default !== undefined) {
      defaults[name] = type.default;
      const decoded = Schema.decodeResult(known[name])(type.default);
      report(`input.${name}.default`, shortly(decoded));
    }
  }
  return { fields, defaults, type: typed(Schema.Struct(known).ast) };
};
