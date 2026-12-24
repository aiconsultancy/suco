import { Option, Schema } from "effect";
import type { AbilityContract } from "suco";
import { escape, prose } from "./html.ts";

/** The parts of JSON Schema that a label can show. */
interface Shape {
  readonly type?: string;
  readonly properties?: Readonly<Record<string, Shape>>;
  readonly required?: ReadonlyArray<string>;
  readonly items?: Shape;
  readonly anyOf?: ReadonlyArray<Shape>;
  readonly additionalProperties?: Shape | boolean;
  readonly pattern?: string;
  readonly maxLength?: number;
}
const nested = Schema.suspend((): Schema.Codec<Shape> => Shape);
const Shape = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  properties: Schema.optionalKey(Schema.Record(Schema.String, nested)),
  required: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  items: Schema.optionalKey(nested),
  anyOf: nested.pipe(Schema.Array, Schema.optionalKey),
  additionalProperties: Schema.optionalKey(
    Schema.Union([Schema.Boolean, nested]),
  ),
  pattern: Schema.optionalKey(Schema.String),
  maxLength: Schema.optionalKey(Schema.Int),
});

const shapeOf = (schema: Schema.Top) =>
  // oxlint-disable-next-line effecttsgo/schema-sync -- a contract of Suco that this cannot read is a mistake in the code
  Schema.decodeSync(Shape)(Schema.toJsonSchemaDocument(schema).schema);

/** The rules of one field. */
export const fieldOf = (schema: Schema.Top, name: string) =>
  shapeOf(schema).properties?.[name];

const WORDS: Readonly<Record<string, string>> = {
  string: "text",
  boolean: "yes or no",
  integer: "number",
  number: "number",
  null: "nothing",
};

const inWords = (shape: Shape): string => {
  if (shape.anyOf) {
    return shape.anyOf.map(inWords).join(", or ");
  }
  if (shape.items) {
    return `list of ${inWords(shape.items)}`;
  }
  if (shape.properties) {
    return Object.keys(shape.properties).join(" + ");
  }
  if (typeof shape.additionalProperties === "object") {
    return `${inWords(shape.additionalProperties)}, by name`;
  }
  return WORDS[shape.type ?? ""] ?? "any data";
};

const DOES = {
  reads: { text: "Reads", colour: "c2" },
  writes: { text: "Writes", colour: "c1" },
  destroys: { text: "Destroys", colour: "c0" },
} as const;

export const colourOf = ({ effect }: AbilityContract) => DOES[effect].colour;

export const doesTag = ({ effect }: AbilityContract) =>
  `<span class="does-tag ${DOES[effect].colour}">${DOES[effect].text}</span>`;

const fields = (schema: Schema.Top) => {
  const { properties = {}, required = [] } = shapeOf(schema);
  const rows = Object.entries(properties).map(
    ([name, shape]) =>
      `<dd><code>${escape(name)}</code><span>${escape(inWords(shape))}${
        required.includes(name) ? "" : " (optional)"
      }</span></dd>`,
  );
  return rows.length === 0 ? ["<dd>Nothing</dd>"] : rows;
};

const part = (title: string, rows: ReadonlyArray<string>) =>
  rows.length === 0 ? "" : `<div><dt>${title}</dt>${rows.join("")}</div>`;

const codes = (names: ReadonlyArray<string>) =>
  names.map((name) => `<dd><code>${escape(name)}</code></dd>`);

/** The contract of an ability, as the label on a carton of juice. */
export const labelOf = (contract: AbilityContract) =>
  `<article class="label" id="${contract.name}">
    <h3>Ability facts</h3>
    <p class="name">${contract.name}</p>
    <p class="about">${prose(contract.description)}</p>
    <dl>
      ${part("Takes", fields(contract.input))}
      ${part("Gives back", fields(contract.output))}
      ${part(
        "Can fail with",
        codes(contract.errors.map(({ identifier }) => identifier)),
      )}
      ${part(
        "Made from",
        contract.uses.map(
          ({ name }) => `<dd><a href="#${name}"><code>${name}</code></a></dd>`,
        ),
      )}
      ${Option.match(contract.state, {
        onNone: () => "",
        onSome: ({ schema }) => part("Remembers", fields(schema)),
      })}
      <div class="row"><dt>Effect</dt>${doesTag(contract)}</div>
    </dl>
  </article>`;
