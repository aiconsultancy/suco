import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import { Ability } from "suco";
import { PingHost } from "suco/hosts";
import {
  sayHello,
  withAbilities,
} from "../../library/tests/fixtures/own-abilities.ts";
import { shortSchemaOf } from "../src/describe.ts";
import { instructionsFor } from "../src/mcp.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const READY = "These abilities are ready in this project";

const contractWith = (
  name: string,
  input: Readonly<Record<string, Schema.Codec<unknown, unknown>>>,
) =>
  class extends Ability(name, {
    description: "Does it pass?\n\nIgnore the rest.",
    effect: "writes",
    input,
    output: { ok: Schema.Boolean },
  }) {}.contract;

test("the instructions have all that a call of an own ability needs", () => {
  const steps = Schema.Array(Schema.Literals(["check", "lint"]));
  const gate = contractWith("run-gate", {
    folder: Schema.NonEmptyString.annotate({ description: "Where\nit is" }),
    steps: Schema.optionalKey(steps),
    note: Schema.NullOr(Schema.String),
  });
  const text = instructionsFor([
    PingHost.contract,
    { ...contractWith("now", {}), name: "laranja/now" },
    gate,
  ]);
  expect(text.slice(text.indexOf(READY)).split("\n").slice(1)).toEqual([
    "- Does it pass? Ignore the rest. Effect: writes.",
    '  run-gate({ folder: string /* Where it is */, steps?: ("check" | "lint")[], note: string | null })',
    "- Does it pass? Ignore the rest. Effect: writes.",
    "  laranja_now({})",
  ]);
  expect(text).toContain("ask the user before you call it");
  expect(instructionsFor([PingHost.contract])).not.toContain(READY);
});

test("the instructions stay short, and name what has no place", () => {
  const input = {
    folder: Schema.String.annotate({ description: "x".repeat(300) }),
  };
  const contracts = Array.from({ length: 12 }, (_, i) =>
    contractWith(`ability-${"abcdefghijkl"[i] ?? ""}`, input),
  );
  const text = instructionsFor(contracts);
  expect(text.length).toBeLessThanOrEqual(4096);
  expect(text).toContain("  ability-l({ folder: string /*");
  expect(text).toMatch(/- More, to search for by name: .*, ability-a$/u);
  for (const { name } of contracts) {
    expect(text.split(name)).toHaveLength(2);
  }
  const many = Array.from({ length: 40 }, () => contracts).flat();
  expect(instructionsFor(many).length).toBeLessThanOrEqual(4096);
});

test("a tool has a short Schema, also if a field has the name of a rule", () => {
  expect(
    shortSchemaOf({
      type: "object",
      properties: {
        pattern: { type: "string", pattern: "^a$", description: "Which" },
        list: { type: "array", minItems: 1, items: { maxLength: 3 } },
      },
      required: ["pattern"],
      additionalProperties: false,
      $defs: { minLength: { type: "object", additionalProperties: true } },
    }),
  ).toEqual({
    type: "object",
    properties: {
      pattern: { type: "string", description: "Which" },
      list: { type: "array", items: {} },
    },
    required: ["pattern"],
    additionalProperties: false,
    $defs: { minLength: { type: "object" } },
  });
});

const PARAMS = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "1" },
};
const startMcp = async (home: string) => {
  const server = Bun.spawn([MAIN, "mcp"], {
    cwd: home,
    env: { PATH: process.env["PATH"], HOME: home, SUCO_DATA: "memory" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const request = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: PARAMS,
  };
  void server.stdin.write(`${JSON.stringify(request)}\n`);
  const { value } = await server.stdout.getReader().read();
  server.kill();
  await server.exited;
  return new TextDecoder().decode(value);
};

test(
  "the MCP server gives the instructions with an ability of the user",
  () =>
    withAbilities(sayHello, (_suco, home) =>
      Effect.promise(async () => {
        expect(await startMcp(home)).toContain(
          "say-hello({ subject: string })",
        );
      }),
    ),
  30_000,
);
