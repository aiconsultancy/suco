import { expect, test } from "bun:test";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpTest } from "effect/ai";
import { Ability } from "suco";
import { Catalogue } from "suco/catalogue";
import { RunLog } from "suco/runs";
import { mcpTools } from "../src/mcp.ts";

class Answer extends Ability("answer", {
  description: "Return the answer. It takes no input.",
  effect: "reads",
  input: {},
  output: { answer: Schema.Int },
}) {}
const AnswerLive = Answer.live(
  Effect.succeed(() => Effect.succeed({ answer: 42 })),
);

const catalogue = Catalogue.layer([AnswerLive]).pipe(
  Layer.provide(RunLog.layerNoop),
);

test("an ability without input is a valid MCP tool", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* McpTest.makeClient(mcpTools, {
        protocols: [McpProtocol.v2025_11_25],
      });
      const { tools } = yield* client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["answer"]);
      const result = yield* client.callTool({ name: "answer", arguments: {} });
      expect(result.structuredContent).toEqual({ answer: 42 });

      const { get } = yield* Catalogue;
      const { invoke } = yield* get("answer");
      for (const input of [{ extra: 1 }, [], 5]) {
        const error = yield* Effect.flip(invoke(input));
        expect(error._tag).toBe("InvalidAbilityInput");
      }
    }).pipe(Effect.scoped, Effect.provide(catalogue)),
  ));
