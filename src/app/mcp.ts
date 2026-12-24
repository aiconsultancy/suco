import { Cause, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { type AbilityContract, toolNameOf } from "../ability/index.ts";
import { Catalogue } from "../catalogue/index.ts";
import { contractOf, errorNamesOf } from "./describe.ts";

const INSTRUCTIONS = `Suco runs abilities: capabilities with checked inputs, outputs and errors.
Before you write a script or a shell command, look for a tool here that does the job.
If no ability fits, compose existing abilities or call create-ability to scaffold a new one, so the next agent can reuse it.
inspect-runs shows what recent runs of an ability did, step by step.`;

const decodeTool = Schema.decodeUnknownEffect(McpSchema.Tool);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

const toolOf = (ability: AbilityContract) => {
  const { name, description, input, output } = contractOf(ability);
  const errors = errorNamesOf(ability);
  // An agent sees the description, but its harness can keep the hints to itself.
  const label = `${description} Effect: ${ability.effect}.`;
  return decodeTool({
    name: toolNameOf(name),
    description:
      errors.length === 0
        ? label
        : `${label} Can fail with ${errors.join(", ")}.`,
    inputSchema: input,
    outputSchema: output,
    annotations: {
      readOnlyHint: ability.effect === "reads",
      destructiveHint: ability.effect === "destroys",
    },
  }).pipe(Effect.orDie);
};

const resultOf = (json: Schema.Json, isError: boolean) =>
  encodeJson(json).pipe(
    Effect.orDie,
    Effect.map((text) =>
      McpSchema.CallToolResult.make({
        isError,
        content: [{ type: "text", text }],
        ...(isError ? {} : { structuredContent: json }),
      }),
    ),
  );

/** Every ability, as a tool for an agent. */
export const mcpTools = Layer.unwrap(
  Effect.gen(function* () {
    const catalogue = yield* Catalogue;
    const tools = yield* Effect.forEach(catalogue.abilities, ({ contract }) =>
      toolOf(contract),
    );

    const byTool = new Map(
      catalogue.abilities.map((ability) => [
        toolNameOf(ability.contract.name),
        ability,
      ]),
    );

    return McpServer.toolSource({
      owns: (name) => byTool.has(name),
      list: Effect.succeed(tools),
      call: (name, payload) =>
        Effect.fromNullishOr(byTool.get(name)).pipe(
          Effect.mapError(() => new Cause.NoSuchElementError(name)),
          Effect.flatMap((ability) =>
            ability.invoke(payload).pipe(
              Effect.flatMap((output) => resultOf(output, false)),
              Effect.catchTags({
                AbilityFailed: ({ error }) => resultOf(error, true),
                InvalidAbilityInput: ({ issue }) =>
                  McpSchema.InvalidParams.make({ message: issue }),
              }),
            ),
          ),
        ),
    });
  }),
);

export const mcpServer = McpServer.runStdio({
  name: "suco",
  version: "0.1.0",
  instructions: INSTRUCTIONS,
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
  registrations: mcpTools,
}).pipe(Effect.provide(McpServer.McpServer.layer));
