import { Option, Schema } from "effect";
import { type AbilityContract, toolNameOf } from "suco";
import { providers } from "./providers.ts";

export interface AbilityGraph {
  readonly ability: string;
  readonly uses: ReadonlyArray<AbilityGraph>;
}

const jsonSchemaOf = (
  schema: Schema.Top,
  onExcessProperty: "ignore" | "error" = "ignore",
) => {
  const document = Schema.toJsonSchemaDocument(schema, { onExcessProperty });
  if (Object.keys(document.definitions).length > 0) {
    return { ...document.schema, $defs: document.definitions };
  }
  return document.schema;
};

const graphOf = ({ name, uses }: AbilityContract): AbilityGraph => ({
  ability: name,
  uses: uses.map(graphOf),
});

export const summaryOf = ({ name, description, effect }: AbilityContract) => ({
  name,
  description,
  effect,
});

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

/** Rules for a value. Suco checks them, so an agent does not have to read them. */
const RULES = ["maxItems", "maxLength", "minItems", "minLength", "pattern"];

/** The JSON Schema without what costs an agent more to read than it helps. */
export const shortSchemaOf = (schema: unknown): unknown => {
  if (Array.isArray(schema)) {
    return schema.map(shortSchemaOf);
  }
  if (!isObject(schema)) {
    return schema;
  }
  const entries = Object.entries(schema)
    .filter(
      ([key, value]) =>
        !RULES.includes(key) &&
        !(key === "additionalProperties" && value === true),
    )
    .map(([key, value]) => [
      key,
      // Here the keys are names, and one can be `pattern`.
      (key === "properties" || key === "$defs") && isObject(value)
        ? Object.fromEntries(
            Object.entries(value).map(([name, field]) => [
              name,
              shortSchemaOf(field),
            ]),
          )
        : shortSchemaOf(value),
    ]);
  return Object.fromEntries(entries);
};

/** The type of a value in a few characters, such as `"check" | "lint"` or `string[]`. */
const typeOf = (schema: unknown): string => {
  if (!isObject(schema)) {
    return typeof schema === "string" ? `"${schema}"` : String(schema);
  }
  const choices = schema["enum"] ?? schema["anyOf"];
  if (Array.isArray(choices)) {
    return choices.map(typeOf).join(" | ");
  }
  if (schema["type"] === "array") {
    const item = typeOf(schema["items"] ?? {});
    return item.includes(" ") ? `(${item})[]` : `${item}[]`;
  }
  return typeof schema["type"] === "string" ? schema["type"] : "unknown";
};

const onOneLine = (text: string) => text.replaceAll(/\s+/gu, " ").trim();

/** What it does and all of its input, so that an agent can call it at once. */
export const introductionOf = (contract: AbilityContract) => {
  const { properties, required } = jsonSchemaOf(contract.input);
  const fields = Object.entries(isObject(properties) ? properties : {}).map(
    ([field, schema]) => {
      const isNeeded = Array.isArray(required) && required.includes(field);
      const about = isObject(schema) ? schema["description"] : undefined;
      const note =
        typeof about === "string" ? ` /* ${onOneLine(about)} */` : "";
      return `${field}${isNeeded ? "" : "?"}: ${typeOf(schema)}${note}`;
    },
  );
  const input = fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
  return `- ${onOneLine(contract.description)} Effect: ${contract.effect}.\n  ${toolNameOf(contract.name)}(${input})`;
};

const isFrom =
  ({ key }: AbilityContract) =>
  ({ abilities }: (typeof providers)[number]) =>
    abilities.some(({ contract }) => contract.key === key);

/** Whether it comes with Suco. */
export const isOfSuco = (contract: AbilityContract) =>
  providers.some(isFrom(contract));

/** What to import an ability of Suco from. */
const importOf = (contract: AbilityContract) =>
  providers
    .filter(isFrom(contract))
    .map(({ name }) => ({ import: `suco/${name}` }))[0];

/** An ability's published contract, with its Schemas as JSON Schema. */
export const contractOf = (contract: AbilityContract) => ({
  ...summaryOf(contract),
  ...importOf(contract),
  uses: contract.uses.map(graphOf),
  input: jsonSchemaOf(contract.input, "error"),
  output: jsonSchemaOf(contract.output),
  errors: contract.errors.map((error) => jsonSchemaOf(error)),
  ...(Object.keys(contract.secrets).length === 0
    ? {}
    : { secrets: contract.secrets }),
  ...(contract.keepResults === 0 ? {} : { keepResults: contract.keepResults }),
  ...Option.match(contract.state, {
    onNone: () => ({}),
    onSome: ({ schema, scope }) => ({
      state: { scope, schema: jsonSchemaOf(schema) },
    }),
  }),
});
