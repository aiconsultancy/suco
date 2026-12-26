import {
  Effect,
  Schema,
  type SchemaAST,
  SchemaGetter,
  SchemaParser,
} from "effect";

/**
 * Do `parse`, and keep each field that the Schema knows. Effect takes the first member of a union
 * that fits, and leaves out a field that only a later one has. So this asks first for members that
 * have all fields. If the value also has a field that no member knows, it gets what Effect gives.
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
 * The JSON of a value that was checked before its secrets were hidden. A text with
 * `<redacted>` in it can break a rule of its field, and that is no fault.
 */
export const checkedBefore = <A, Encoded>(schema: Schema.Codec<A, Encoded>) =>
  jsonOf(schema, { disableChecks: true });
