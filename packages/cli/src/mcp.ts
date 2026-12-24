import { Cause, Effect, Layer, Result, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { type AbilityContract, labelOf, toolNameOf } from "suco";
import { Catalogue } from "suco/catalogue";
import { version } from "suco/package.json";
import { CodeFailed, makeCode } from "./code.ts";
import { contractOf } from "./describe.ts";

const INSTRUCTIONS = `Suco runs abilities: capabilities with checked inputs, outputs and errors.
Before you write a script or a shell command, look for a tool here that does the job.
If no ability fits, compose existing abilities, look for one of other people with find-shared-abilities, or call create-ability to scaffold a new one, so the next agent can reuse it.
inspect-runs shows what recent runs of an ability did, step by step.
If an ability fails with SecretMissing, tell the user what to set and where. Do not ask for the value.`;

const decodeTool = Schema.decodeUnknownEffect(McpSchema.Tool);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

const CodeInput = Schema.Struct({ program: Schema.String });
const decodeCode = Schema.decodeUnknownEffect(CodeInput);
const encodeFailure = Schema.encodeEffect(CodeFailed);
const codeTool = decodeTool({
  name: "code",
  description: `Combine Suco abilities in JavaScript with loops, filters and parallel calls. No direct files, network, imports or timers.
search("") lists abilities. search("words") gives matching contracts. Use exact names including namespaces: await tools["owner/name"](input). Call destructive abilities as separate tools.
Catch failures with try { ... } catch (e) { return [e._tag, e] }. Return JSON. Suco includes console logs.
Example: return await Promise.all(["127.0.0.1", "::1"].map(host => tools["ping-host"]({ host })))`,
  inputSchema: Schema.toJsonSchemaDocument(CodeInput).schema,
  annotations: { readOnlyHint: false, destructiveHint: false },
}).pipe(Effect.orDie);

const toolOf = (ability: AbilityContract) => {
  const { name, input, output } = contractOf(ability);
  return decodeTool({
    name: toolNameOf(name),
    // An agent sees this, but its harness can keep the hints to itself.
    description: labelOf(ability),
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
    const runCode = yield* makeCode;
    const tools = yield* Effect.forEach(catalogue.abilities, ({ contract }) =>
      toolOf(contract),
    );

    const byTool = new Map(
      catalogue.abilities.map((ability) => [
        toolNameOf(ability.contract.name),
        ability,
      ]),
    );

    const callCode = Effect.fnUntraced(function* (payload: unknown) {
      const { program } = yield* decodeCode(payload).pipe(
        Effect.mapError(({ message }) =>
          McpSchema.InvalidParams.make({ message }),
        ),
      );
      const result = yield* Effect.result(runCode(program));
      return Result.isSuccess(result)
        ? yield* resultOf(result.success, false)
        : yield* resultOf(
            yield* encodeFailure(result.failure).pipe(Effect.orDie),
            true,
          );
    });

    return McpServer.toolSource({
      owns: (name) => name === "code" || byTool.has(name),
      list: Effect.succeed([...tools, yield* codeTool]),
      call: (name, payload) =>
        name === "code"
          ? callCode(payload)
          : Effect.fromNullishOr(byTool.get(name)).pipe(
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
  version,
  instructions: INSTRUCTIONS,
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
  registrations: mcpTools,
}).pipe(Effect.provide(McpServer.McpServer.layer));
