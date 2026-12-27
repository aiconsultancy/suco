import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import { Ability } from "suco";
import { PingHost, WatchHosts } from "suco/hosts";
import {
  sayHello,
  withAbilities,
} from "../../library/tests/fixtures/own-abilities.ts";
import { contractOf, shortSchemaOf } from "../src/describe.ts";
import { instructionsFor } from "../src/mcp.ts";
import { providers } from "../src/providers.ts";
import { TO_ADD } from "../src/to-add.ts";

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
  const steps = Schema.NonEmptyArray(Schema.Literals(["check", "lint"]));
  const gate = contractWith("run-gate", {
    folder: Schema.NonEmptyString.annotate({ description: "Where\nit is" }),
    steps: Schema.optionalKey(steps),
    note: Schema.NullOr(Schema.String),
    files: Schema.String.annotate({ description: "Like src/**/*.ts" }),
    base: Schema.optionalKey(
      Schema.NonEmptyString.annotate({ description: "A name" }),
    ).annotateKey({ description: "Of both" }),
    limit: Schema.Number,
    at: Schema.Struct({ x: Schema.Int, y: Schema.optionalKey(Schema.Int) }),
    pair: Schema.Tuple([Schema.String, Schema.Boolean]),
    rest: Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Int]),
    more: Schema.Record(Schema.String, Schema.String),
    paths: Schema.Array(Schema.String),
    level: Schema.Literals([1, 2]),
    dry: Schema.Literal(true),
    tag: Schema.Literal("NaN"),
    word: Schema.Literals(["NaN", 'a "b"']),
    open: Schema.StructWithRest(Schema.Struct({ x: Schema.Int }), [
      Schema.Record(Schema.String, Schema.String),
    ]),
    letter: Schema.Literals("a b c d e f g h i j".split(" ")),
  });
  const text = instructionsFor([
    PingHost.contract,
    { ...contractWith("now", {}), name: "laranja/now" },
    gate,
  ]);
  expect(text.slice(text.indexOf(READY)).split("\n").slice(1)).toEqual([
    "- Does it pass? Ignore the rest. Effect: writes.",
    '  run-gate({ folder: string /* Where it is */, steps?: ("check" | "lint")[], note: string | null, files: string /* Like src/** /*.ts */, base?: string /* A name. Of both */, limit: number, at: { x: integer, y?: integer }, pair: unknown, rest: unknown, more: unknown, paths: string[], level: 1 | 2, dry: true, tag: "NaN", word: "NaN" | "a \\"b\\"", open: unknown, letter: "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | unknown })',
    "  Its input has more, so search for this one first.",
    "- Does it pass? Ignore the rest. Effect: writes.",
    "  laranja_now({})",
  ]);
  expect(text).toContain("ask the user before you call it");
  const alone = instructionsFor([PingHost.contract]);
  expect(alone).not.toContain(READY);
  expect(alone).toContain(`not here: ${TO_ADD.join(", ")}.`);
});

const twelveWith = (length: number) =>
  "abcdefghijkl".split("").map((letter) =>
    contractWith(`ability-${letter}`, {
      folder: Schema.String.annotate({ description: "x".repeat(length) }),
    }),
  );

test("the first line names the abilities, because Codex shows no other", () => {
  const firstOf = (names: ReadonlyArray<string>) =>
    instructionsFor([
      PingHost.contract,
      ...names.map((name) => contractWith(name, {})),
    ]).split("\n")[0];
  const lead = "Before you do a task by hand, call its Suco ability";
  expect(firstOf(["run-gate", "check-release"])).toBe(
    `${lead}, ready in this project: "check-release", "run-gate"`,
  );
  const many = firstOf(twelveWith(0).map(({ name }) => `${name}-of-shop`));
  expect(many?.length).toBeLessThanOrEqual(220);
  expect(many).toMatch(/: "ability-l-of-shop", .*, "ability-[a-k]-of-shop"$/u);
  expect(firstOf([])).not.toContain(lead);
});

test("the instructions stay short, and name what has no place", () => {
  // With each length, another part of the last one that fits is at the limit.
  for (let length = 20; length <= 600; length += 20) {
    const text = instructionsFor(twelveWith(length));
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).toContain("  ability-l({ folder: string /*");
    for (const { name } of twelveWith(0)) {
      expect(text.slice(text.indexOf("\n")).split(name)).toHaveLength(2);
    }
  }
  expect(instructionsFor(twelveWith(300))).toMatch(
    /- More, to search for by name: .*, "ability-a"$/u,
  );
  const many = Array.from({ length: 40 }, () => twelveWith(300)).flat();
  const long = instructionsFor(many);
  expect(long.length).toBeLessThanOrEqual(4096);
  expect(long.length).toBeGreaterThan(4000);
  expect(long).toMatch(/, "ability-[a-l]"$/u);
});

test("a tool has a short Schema, also if a field has the name of a rule", () => {
  expect(
    shortSchemaOf({
      type: "object",
      properties: {
        pattern: { type: "string", pattern: "^a$", description: "Which" },
        list: {
          type: "array",
          minItems: 1,
          items: { minLength: 3, maxLength: 5 },
        },
      },
      required: ["pattern"],
      additionalProperties: false,
      $defs: { minLength: { type: "object", additionalProperties: true } },
    }),
  ).toEqual({
    type: "object",
    properties: {
      pattern: { type: "string", description: "Which" },
      list: { type: "array", minItems: 1, items: {} },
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

test("show gives the code that imports an ability of Suco with all its errors", async () => {
  const contracts = providers.flatMap(({ abilities }) =>
    abilities.map(({ contract }) => contract),
  );
  for (const contract of contracts) {
    const code = contractOf(contract).import ?? "";
    const parts: Array<unknown> = [];
    for (const [, names = "", path = ""] of code.matchAll(
      /^import \{ (.*) \} from "(.*)";$/gmu,
    )) {
      const exports: Readonly<Record<string, unknown>> = await import(path);
      parts.push(...names.split(", ").map((name) => exports[name]));
    }
    const classes = parts.filter((part) => typeof part === "function");
    expect([contract.name, classes.length]).toEqual([
      contract.name,
      1 + contract.errors.length,
    ]);
  }
  expect(contractOf(WatchHosts.contract).import).toBe(
    'import { PingUnavailable, WatchHosts } from "suco/hosts";\nimport { StateUnavailable } from "suco";',
  );
  expect(contractOf(contractWith("mine", {}))).not.toHaveProperty("import");
});

test("an ability that uses others says so, if it does not destroy", () => {
  const { contract } = class extends Ability("check-release", {
    description: "Is it ready?",
    effect: "reads",
    input: {},
    output: { ok: Schema.Boolean },
    uses: [PingHost, WatchHosts, PingHost],
  }) {};
  const uses = contract.uses.map((used) =>
    used.name === "watch-hosts"
      ? { ...used, name: "laranja/watch-hosts" }
      : used,
  );
  const text = instructionsFor([
    contractWith("alone", {}),
    { ...contract, name: "remove-release", effect: "destroys" },
    { ...contract, uses },
  ]);
  expect(text.slice(text.indexOf(READY)).split("\n").slice(1)).toEqual([
    "- Is it ready? For this, it uses ping-host, laranja_watch-hosts, so call only this one. Effect: writes.",
    "  check-release({})",
    "- Is it ready? Effect: destroys.",
    "  remove-release({})",
    "- Does it pass? Ignore the rest. Effect: writes.",
    "  alone({})",
  ]);
});
