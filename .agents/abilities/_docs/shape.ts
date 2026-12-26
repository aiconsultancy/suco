import { Schema } from "effect";

/** The parts of JSON Schema that the reference shows. */
export interface Shape {
  readonly description?: string;
  readonly type?: string;
  readonly properties?: Readonly<Record<string, Shape>>;
  readonly required?: ReadonlyArray<string>;
  readonly items?: Shape;
  readonly anyOf?: ReadonlyArray<Shape>;
  readonly additionalProperties?: Shape | boolean;
}
const nested = Schema.suspend((): Schema.Codec<Shape> => Shape);
export const Shape = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
  properties: Schema.optionalKey(Schema.Record(Schema.String, nested)),
  required: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  items: Schema.optionalKey(nested),
  anyOf: nested.pipe(Schema.Array, Schema.optionalKey),
  additionalProperties: Schema.optionalKey(
    Schema.Union([Schema.Boolean, nested]),
  ),
});

const WORDS: Readonly<Record<string, string>> = {
  string: "text",
  boolean: "yes or no",
  integer: "number",
  number: "number",
  null: "nothing",
};

/** The type of a value, for people. */
export const inWords = (shape: Shape): string => {
  if (shape.anyOf) {
    return shape.anyOf.map(inWords).join(", or ");
  }
  if (shape.items) {
    return `list of ${inWords(shape.items)}`;
  }
  if (shape.properties) {
    return `{ ${Object.keys(shape.properties).join(", ")} }`;
  }
  if (typeof shape.additionalProperties === "object") {
    return `${inWords(shape.additionalProperties)}, by name`;
  }
  return WORDS[shape.type ?? ""] ?? "any data";
};
