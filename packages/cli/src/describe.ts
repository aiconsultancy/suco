import { Option, Predicate, Schema } from "effect";
import * as suco from "suco";
import { type AbilityContract, toolNameOf } from "suco";
import * as commands from "suco/commands";
import * as http from "suco/http";
import { modulesOfProviders, providers } from "./providers.ts";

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

/** Suco checks these rules itself, so an agent does not have to read them. */
const RULES = ["maxLength", "minLength", "pattern"];

/** The JSON Schema without the parts that cost an agent more to read than they help. */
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

/** With more choices than this, a type is not short. */
const MOST_CHOICES = 8;
/** Effect writes these numbers as texts, because JSON does not have them. */
const NO_NUMBERS: ReadonlyArray<unknown> = ["Infinity", "-Infinity", "NaN"];

const literalOf = (value: unknown) =>
  typeof value === "string"
    ? `"${value.replaceAll('"', String.raw`\"`)}"`
    : String(value);

const choicesOf = (choices: ReadonlyArray<unknown>): string => {
  const all = choices
    .map((one) => (isObject(one) ? typeOf(one) : literalOf(one)))
    .filter((type) => type !== "");
  return all.length > MOST_CHOICES
    ? `${all.slice(0, MOST_CHOICES).join(" | ")} | unknown`
    : all.join(" | ");
};

const listOf = ({
  prefixItems,
  items,
}: Readonly<Record<string, unknown>>): string => {
  const item = typeOf(items);
  // A list that cannot be empty has its first item apart, with the same type.
  if (
    Array.isArray(prefixItems) &&
    !prefixItems.every((one) => typeOf(one) === item)
  ) {
    return "unknown";
  }
  return item.includes(" ") ? `(${item})[]` : `${item}[]`;
};

/**
 * The type of a value in a few characters, such as `"check" | "lint"` or `string[]`. It is
 * `unknown` if that would take more, and an agent then looks at the Schema of the tool.
 */
const typeOf = (schema: unknown): string => {
  if (!isObject(schema)) {
    return "unknown";
  }
  const { type, properties, enum: values, anyOf } = schema;
  if (Array.isArray(values)) {
    const isNoNumber =
      values.length === NO_NUMBERS.length &&
      values.every((one) => NO_NUMBERS.includes(one));
    return isNoNumber ? "" : choicesOf(values);
  }
  if (Array.isArray(anyOf)) {
    return choicesOf(anyOf);
  }
  if (type === "array") {
    return listOf(schema);
  }
  // Other fields can be in `allOf`.
  if (type === "object" && isObject(properties) && !("allOf" in schema)) {
    return fieldsOf(schema);
  }
  return typeof type === "string" && type !== "object" ? type : "unknown";
};

/**
 * Put a text of the author in one line, and break the end of a comment in it, so that it cannot end
 * the comment that it is in.
 */
const quoted = (text: string) =>
  text.replaceAll(/\s+/gu, " ").replaceAll("*/", "* /").trim();

/** Effect puts some descriptions into `allOf`, such as each one of `annotateKey`. */
const aboutOf = ({ description, allOf }: Readonly<Record<string, unknown>>) =>
  [{ description }, ...(Array.isArray(allOf) ? allOf : [])]
    .map((part: unknown) => (isObject(part) ? part["description"] : ""))
    .filter((text) => typeof text === "string" && text !== "")
    .join(". ");

const fieldsOf = ({
  properties,
  required,
}: Readonly<Record<string, unknown>>): string => {
  const fields = Object.entries(isObject(properties) ? properties : {}).map(
    ([field, schema]) => {
      const isNeeded = Array.isArray(required) && required.includes(field);
      const about = isObject(schema) ? aboutOf(schema) : "";
      const note = about === "" ? "" : ` /* ${quoted(about)} */`;
      return `${field}${isNeeded ? "" : "?"}: ${typeOf(schema)}${note}`;
    },
  );
  return fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
};

/** What it does and what it takes, so that an agent can call it at once. */
export const introductionOf = (contract: AbilityContract) => {
  const input = contract.input.pipe(jsonSchemaOf, fieldsOf);
  const used = new Set(contract.uses.map(({ name }) => toolNameOf(name)));
  // Without this sentence, a small model often does the steps itself. An ability that destroys does
  // not get it: a step before the call, such as a look at what will go, can be right.
  const all =
    used.size === 0 || contract.effect === "destroys"
      ? ""
      : ` For this, it uses ${[...used].join(", ")}, so call only this one.`;
  const call = `- ${quoted(contract.description)}${all} Effect: ${contract.effect}.\n  ${toolNameOf(contract.name)}(${input})`;
  return /\bunknown\b/u.test(input)
    ? `${call}\n  Its input has more, so search for this one first.`
    : call;
};

/** Whether it comes with Suco. */
export const isOfSuco = ({ key }: AbilityContract) =>
  providers.some(({ abilities }) =>
    abilities.some(({ contract }) => contract.key === key),
  );

/** The code that imports an ability of Suco, and each error that it can fail with. */
const importOf = ({ key, errors }: AbilityContract) => {
  const isPart = (value: unknown) =>
    typeof value === "function" &&
    (errors.some((error) => error === value) ||
      (Predicate.hasProperty(value, "contract") &&
        Predicate.hasProperty(value.contract, "key") &&
        value.contract.key === key));
  return Object.entries({
    ...modulesOfProviders,
    suco,
    "suco/commands": commands,
    "suco/http": http,
  })
    .map(([path, exports]): [string, ReadonlyArray<string>] => [
      path,
      Object.entries(exports)
        .filter(([, value]) => isPart(value))
        .map(([name]) => name),
    ])
    .filter(([, names]) => names.length > 0)
    .map(([path, names]) => `import { ${names.join(", ")} } from "${path}";`)
    .join("\n");
};

/** An ability's published contract, with its Schemas as JSON Schema. */
export const contractOf = (contract: AbilityContract) => ({
  ...summaryOf(contract),
  ...(isOfSuco(contract) ? { import: importOf(contract) } : {}),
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
