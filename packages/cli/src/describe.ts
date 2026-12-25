import { Option, Schema } from "effect";
import type { AbilityContract } from "suco";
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

/** What to import an ability of Suco from. */
const importOf = ({ key }: AbilityContract) =>
  providers
    .filter(({ abilities }) =>
      abilities.some(({ contract }) => contract.key === key),
    )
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
