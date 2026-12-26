import {
  Effect,
  Schema,
  type SchemaAST,
  SchemaGetter,
  SchemaParser,
} from "effect";

/**
 * Do `parse`, but keep each field that the Schema knows. For a union, Effect takes the first member
 * that fits, and drops the fields that only a later member has. So this first asks for a member
 * that has all the fields. If no member has them all, the caller gets the usual result of Effect.
 */
export const keepFields =
  <A, B, E, R>(
    parse: (
      value: A,
      options?: SchemaAST.ParseOptions,
    ) => Effect.Effect<B, E, R>,
    options: SchemaAST.ParseOptions = {},
  ) =>
  (value: A) =>
    parse(value, { ...options, onExcessProperty: "error" }).pipe(
      Effect.catch(() => parse(value, options)),
    );

/** The JSON of a value, with each of its fields. */
export const jsonOf = <A, Encoded>(
  schema: Schema.Codec<A, Encoded>,
  options?: SchemaAST.ParseOptions,
): Schema.Codec<A, Schema.Json> => {
  const codec = Schema.toCodecJson(schema);
  return Schema.Json.pipe(
    Schema.decodeTo(
      Schema.declare((_value): _value is A => true),
      {
        decode: SchemaGetter.transformEffect(
          keepFields(SchemaParser.decodeEffect(codec), options),
        ),
        encode: SchemaGetter.transformEffect(
          keepFields(SchemaParser.encodeEffect(codec), options),
        ),
      },
    ),
  );
};

/**
 * The JSON of a value that was checked before its secrets were hidden. A text with `<redacted>` in
 * it can break a rule of its field, and here that is not an error.
 */
export const checkedBefore = <A, Encoded>(schema: Schema.Codec<A, Encoded>) =>
  jsonOf(schema, { disableChecks: true });
