import { Option } from "effect";
import { Tool } from "effect/ai";
import type { AbilityContract } from "../ability/index.ts";

export interface AbilityGraph {
  readonly ability: string;
  readonly uses: ReadonlyArray<AbilityGraph>;
}

const graphOf = ({ name, uses }: AbilityContract): AbilityGraph => ({
  ability: name,
  uses: uses.map(graphOf),
});

export const summaryOf = ({ name, description, effect }: AbilityContract) => ({
  name,
  description,
  effect,
});

/** The names of the errors that an ability declares. */
export const errorNamesOf = ({ errors }: AbilityContract) =>
  errors.map(({ identifier }) => identifier);

/** An ability's published contract, with its Schemas as JSON Schema. */
export const contractOf = (contract: AbilityContract) => ({
  ...summaryOf(contract),
  uses: contract.uses.map(graphOf),
  input: Tool.getJsonSchemaFromSchema(contract.input),
  output: Tool.getJsonSchemaFromSchema(contract.output),
  errors: contract.errors.map((error) => Tool.getJsonSchemaFromSchema(error)),
  ...Option.match(contract.state, {
    onNone: () => ({}),
    onSome: ({ schema, scope }) => ({
      state: { scope, schema: Tool.getJsonSchemaFromSchema(schema) },
    }),
  }),
});
