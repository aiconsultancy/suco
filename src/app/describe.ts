import { Option, Schema } from "effect";
import type { AbilityContract } from "../ability/index.ts";

export interface AbilityGraph {
  readonly ability: string;
  readonly uses: ReadonlyArray<AbilityGraph>;
}

const jsonSchemaOf = (schema: Schema.Top) => {
  const document = Schema.toJsonSchemaDocument(schema);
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

/** An ability's published contract, with its Schemas as JSON Schema. */
export const contractOf = (contract: AbilityContract) => ({
  ...summaryOf(contract),
  uses: contract.uses.map(graphOf),
  input: jsonSchemaOf(contract.input),
  output: jsonSchemaOf(contract.output),
  errors: contract.errors.map(jsonSchemaOf),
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
