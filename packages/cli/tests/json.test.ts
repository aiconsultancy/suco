import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { here } from "../../../tests/fixtures/run.ts";
import { withoutHalves } from "../src/json.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
/** Each has a whole emoji, and then the first or the second half of one. */
const FIRST = "a😀\uD83D";
const SECOND = "\uDE00 b😀";
const home = mkdtempSync(join(tmpdir(), "suco-json-"));

beforeAll(() => {
  const folder = join(home, ".agents/abilities/cut-text");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "contract.ts"),
    `import { Schema } from "effect";
import { Ability } from "suco";
const texts = Schema.Record(Schema.String, Schema.Array(Schema.String));
export class Cut extends Schema.TaggedError<Cut>()("Cut", { texts }) {}
export class CutText extends Ability("cut-text", {
  description: "Cut an emoji in two.",
  effect: "reads",
  input: { fails: Schema.Boolean },
  output: { texts },
  errors: [Cut],
}) {}
`,
  );
  writeFileSync(
    join(folder, "run.ts"),
    `import { Effect } from "effect";
import { Cut, CutText } from "./contract.ts";
const texts = { ["a😀b😀".slice(0, 5)]: ["a😀b😀".slice(0, 5), "😀 b😀".slice(1)] };
export const CutTextImplementation = CutText.implement(
  Effect.succeed(({ fails }) =>
    fails ? Cut.make({ texts }) : Effect.succeed({ texts }),
  ),
);
`,
  );
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const suco = async (args: ReadonlyArray<string>, stdin = "") => {
  const child = Bun.spawn([process.execPath, MAIN, ...args], {
    cwd: home,
    env: { PATH: process.env["PATH"], HOME: home, SUCO_DATA: "memory" },
    stdin: new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { out, err };
};

const sucoHere = async (args: ReadonlyArray<string>) => {
  try {
    const { stdout, stderr } = await here(args, {
      folder: home,
      env: { SUCO_DATA: "memory" },
    });
    return { out: stdout, err: stderr };
  } catch (error) {
    return {
      out: "",
      err: error instanceof Error ? error.message : String(error),
    };
  }
};

/** What a strict program does: it reads the JSON, and refuses half of a character anywhere in it. */
const readStrictly = (json: string): unknown =>
  JSON.parse(json, (key, value: unknown) => {
    const texts = [key, value].filter((one) => typeof one === "string");
    if (!texts.every((text) => text.isWellFormed())) {
      throw new Error(`Half of a character: ${JSON.stringify(texts)}`);
    }
    return value;
  });

const TEXTS = { "a😀b\uFFFD": ["a😀b\uFFFD", "\uFFFD b😀"] };

test("half of a character is a sign for it, and nothing else changes", () => {
  expect(() => readStrictly(JSON.stringify([FIRST]))).toThrow("Half");
  expect(() => readStrictly(JSON.stringify({ [SECOND]: 1 }))).toThrow("Half");
  const half = JSON.stringify({ [FIRST]: [SECOND, "\uD83D\uD83D\uDE00"] });
  expect(readStrictly(withoutHalves(half))).toEqual({
    "a😀\uFFFD": ["\uFFFD b😀", "\uFFFD😀"],
  });
  // A text about such a code has a \ of its own, also before a real half.
  const about = ["\\ud83d", "\\\\ud83d", "\\u0041 \\ude00", "\\\uD83D"];
  expect(readStrictly(withoutHalves(JSON.stringify(about)))).toEqual([
    ...about.slice(0, 3),
    "\\\uFFFD",
  ]);
  // Some programs write a whole one in this way too.
  const whole = String.raw`["\ud83d\ude00","\\\ud83d\ude00"]`;
  for (const text of ["", "{}", JSON.stringify("ü😀\u001B\u2028"), whole]) {
    expect(withoutHalves(text)).toBe(text);
  }
});

test("a half after many slashes is found too", () => {
  const text = "\\".repeat(2_000_000);
  const json = withoutHalves(JSON.stringify(`${text}\uD83D`));
  expect(json.endsWith('\\\\\uFFFD"')).toBe(true);
});
test("a large JSON costs nearly nothing", () => {
  const texts = {
    text: "2026-12-27 GET /a 😀\n".repeat(500_000),
    slashes: "\\".repeat(10_000_000),
    codes: "\\ud83d".repeat(1_000_000),
  };
  for (const [name, text] of Object.entries(texts)) {
    const json = JSON.stringify(text);
    const start = performance.now();
    expect(withoutHalves(json)).toBe(json);
    // It takes a few milliseconds, and up to 100 with such codes in the text. A slow computer needs more.
    expect({ name, fast: performance.now() - start < 1500 }).toEqual({
      name,
      fast: true,
    });
  }
});

test("suco run and suco code print no half, also in an error", async () => {
  const good = await sucoHere([
    "run",
    "cut-text",
    "--input",
    '{"fails":false}',
  ]);
  const bad = await sucoHere(["run", "cut-text", "--input", '{"fails":true}']);
  const code = await sucoHere([
    "code",
    'console.log("😀".slice(1)); return ["😀".slice(0, 1)]',
  ]);
  const wrong = await suco(["code", 'throw new Error("😀".slice(0, 1))']);
  expect(readStrictly(good.out)).toEqual({ texts: TEXTS });
  expect(readStrictly(bad.err)).toMatchObject({
    error: { _tag: "Cut", texts: TEXTS },
  });
  expect(readStrictly(code.out)).toMatchObject({ value: ["\uFFFD"] });
  expect(readStrictly(wrong.err)).toMatchObject({
    _tag: "CodeFailed",
    message: expect.stringContaining("\uFFFD"),
  });
});

test("no message of the MCP server has a half", async () => {
  const call = (id: number, name: string, given: unknown) => ({
    id,
    method: "tools/call",
    params: { name, arguments: given },
  });
  const start = {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  };
  const messages = [
    { id: 1, method: "initialize", params: start },
    { method: "notifications/initialized" },
    call(2, "cut-text", { fails: false }),
    call(3, "cut-text", { fails: true }),
    call(4, "code", { program: 'return { ["😀".slice(1)]: 1 }' }),
    call(5, FIRST, {}),
  ];
  const { out } = await suco(
    ["mcp"],
    messages
      .map((one) => `${JSON.stringify({ jsonrpc: "2.0", ...one })}\n`)
      .join(""),
  );
  const answers = new Map(
    out
      .trim()
      .split("\n")
      .map((line) => {
        const answer = Schema.decodeUnknownSync(
          Schema.Struct({
            id: Schema.Int,
            result: Schema.optionalKey(
              Schema.Struct({
                structuredContent: Schema.optionalKey(Schema.Json),
                content: Schema.Struct({ text: Schema.String }).pipe(
                  Schema.Array,
                  Schema.optionalKey,
                ),
              }),
            ),
            error: Schema.optionalKey(
              Schema.Struct({ message: Schema.String }),
            ),
          }),
        )(readStrictly(line));
        return [answer.id, answer] as const;
      }),
  );
  // An agent reads the text, and that is a JSON too.
  const textOf = (id: number) =>
    readStrictly(answers.get(id)?.result?.content?.[0]?.text ?? "");
  expect(answers.get(2)?.result?.structuredContent).toEqual({ texts: TEXTS });
  expect(textOf(2)).toEqual({ texts: TEXTS });
  expect(textOf(3)).toEqual({ _tag: "Cut", texts: TEXTS });
  expect(textOf(4)).toEqual({ value: { "\uFFFD": 1 } });
  expect(answers.get(5)?.error?.message).toContain("a😀\uFFFD");
});
