import * as AI from "@alchemy.run/ai";
import { Schema, SchemaGetter, SchemaParser } from "effect";
import { type AbilityClass, labelOf } from "suco";

const STRICT = { onExcessProperty: "error" } as const;

/**
 * JSON for `schema` that refuses a field which it does not have. Alchemy decodes the input of
 * a tool and publishes its JSON Schema without options, so both are a part of this one.
 */
const strictJson = <A, Encoded>(
  schema: Schema.Codec<A, Encoded>,
): Schema.Codec<A, Schema.Json> => {
  const codec = Schema.toCodecJson(schema);
  const { schema: root, definitions } = Schema.toJsonSchemaDocument(
    schema,
    STRICT,
  );
  const published =
    Object.keys(definitions).length === 0
      ? root
      : { ...root, $defs: definitions };
  return Schema.Json.check(
    Schema.makeFilter(() => true, { toJsonSchema: () => published }),
  ).pipe(
    Schema.decodeTo(
      Schema.declare((_value): _value is A => true),
      {
        decode: SchemaGetter.transformEffect(
          SchemaParser.decodeEffect(codec, { ...STRICT, errors: "all" }),
        ),
        encode: codec.pipe(
          SchemaParser.encodeEffect,
          SchemaGetter.transformEffect,
        ),
      },
    ),
  );
};

/** Identifies the tool of an ability. */
export interface AbilityTool<Name extends string> {
  readonly "~suco/alchemy/Tool": Name;
}

/**
 * An ability as an Alchemy tool, for a process or a harness. The program that
 * runs it must provide the `layer` of the ability.
 */
export const asTool = <const Name extends string, I, O, E>(
  ability: AbilityClass<Name, I, O, E>,
) => {
  const { name, effect, input, output, error } = ability.contract;
  return AI.Tool<AbilityTool<Name>>()(
    name,
    {
      description: labelOf(ability.contract),
      // Alchemy uses these as they are, and a model gives and gets JSON.
      parameters: strictJson(input),
      success: Schema.toCodecJson(output),
      failure: Schema.toCodecJson(error),
      // A call that a crash cut off can have changed something already.
      replay: effect === "reads" ? "safe" : "unsafe",
    },
    ability.handler,
  );
};
