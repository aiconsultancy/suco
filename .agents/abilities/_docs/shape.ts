import { Schema } from "effect";

const Choice = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]);

/** The parts of JSON Schema that the reference shows. */
export interface Shape {
  readonly description?: string;
  readonly type?: string;
  readonly enum?: ReadonlyArray<typeof Choice.Type>;
  readonly properties?: Readonly<Record<string, Shape>>;
  readonly required?: ReadonlyArray<string>;
  readonly items?: Shape;
  readonly anyOf?: ReadonlyArray<Shape>;
  readonly allOf?: ReadonlyArray<Shape>;
  readonly additionalProperties?: Shape | boolean;
}
const nested = Schema.suspend((): Schema.Codec<Shape> => Shape);
export const Shape = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
  enum: Choice.pipe(Schema.Array, Schema.optionalKey),
  properties: Schema.optionalKey(Schema.Record(Schema.String, nested)),
  required: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  items: Schema.optionalKey(nested),
  anyOf: nested.pipe(Schema.Array, Schema.optionalKey),
  allOf: nested.pipe(Schema.Array, Schema.optionalKey),
  additionalProperties: Schema.optionalKey(
    Schema.Union([Schema.Boolean, nested]),
  ),
});

/** Effect puts some descriptions into `allOf`, such as each one of `annotateKey`. */
export const aboutOf = ({ description, allOf = [] }: Shape): string =>
  [description, ...allOf.map(aboutOf)].filter(Boolean).join(". ");

const WORDS: Readonly<Record<string, string>> = {
  string: "text",
  boolean: "yes or no",
  integer: "number",
  number: "number",
  null: "nothing",
};

/** Effect writes these numbers as texts, because JSON does not have them. */
const NO_NUMBERS: ReadonlyArray<typeof Choice.Type> = [
  "Infinity",
  "-Infinity",
  "NaN",
];
const isNoNumber = ({ enum: values = [] }: Shape) =>
  values.length > 0 && values.every((value) => NO_NUMBERS.includes(value));

/** The type of a value, for people. */
export const inWords = (shape: Shape): string => {
  if (shape.anyOf) {
    return shape.anyOf
      .filter((one) => !isNoNumber(one))
      .map(inWords)
      .join(", or ");
  }
  if (shape.enum) {
    return shape.enum
      .map((value) =>
        typeof value === "string" ? `"${value}"` : String(value),
      )
      .join(" or ");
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
