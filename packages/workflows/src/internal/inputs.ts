import {
  Effect,
  type JsonSchema,
  Result,
  Schema,
  SchemaRepresentation,
} from "effect";
import type { InputType, Workflow } from "../schemas.ts";
import { codecOf, type JsonCodec, problemOfData, typed } from "./types.ts";
import type { Report } from "./typing.ts";

/** In JSON Schema, an object can have other fields too, unless the Schema forbids it. */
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
    // This throws if a pattern is not correct.
    try: () =>
      SchemaRepresentation.fromJsonSchemaDocument(
        { dialect: "draft-2020-12", schema: closed(type), definitions: {} },
        { patterns: "apply" },
      ),
    catch: String,
  });

export const checkInput = (input: Workflow["input"], report: Report) => {
  /** The inputs as a caller gives them. One with a default can be missing. */
  const fields: Record<string, JsonCodec> = {};
  /** The inputs as the steps see them. */
  const known: Record<string, JsonCodec> = {};
  for (const [name, type] of Object.entries(input ?? {})) {
    const schema = schemaOf(type);
    if (Result.isFailure(schema)) {
      report(`input.${name}`, schema.failure);
      continue;
    }
    const { ast } = schema.success;
    known[name] = codecOf(typed(ast));
    fields[name] = known[name];
    if (type.default !== undefined) {
      // Keep the value used by this call, even if a later file changes the default.
      fields[name] = known[name].pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(type.default)),
      );
      report(`input.${name}.default`, problemOfData(known[name], type.default));
    }
  }
  return { fields, type: typed(Schema.Struct(known).ast) };
};
