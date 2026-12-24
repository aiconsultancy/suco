import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FENCE_PARENT = join(ROOT, "tests", ".effect-fence-tmp");

const OxlintOutput = Schema.Struct({
  diagnostics: Schema.Array(
    Schema.Struct({
      code: Schema.optionalKey(Schema.String),
      filename: Schema.optionalKey(Schema.String),
    }),
  ),
});

const RESTRICTED = "eslint(no-restricted-properties)";

/** Mistakes in a file, and how often the linter must report each rule there. */
const CASES: ReadonlyArray<{
  readonly path: string;
  readonly code: ReadonlyArray<string>;
  readonly rules: Readonly<Record<string, number>>;
}> = [
  {
    path: "packages/w/src/service.ts",
    code: [
      'import { Context, Effect, Layer } from "effect";',
      "export interface Bad { readonly load: () => Promise<string>; }",
      "export let count = 0;",
      "export const cache = new Map<string, string>();",
      "export const r1 = Effect.runPromise(Effect.succeed(1));",
      "export const r2 = Effect.succeed(1).pipe(Effect.runSync);",
      "export const r3 = Layer.launch(Layer.empty);",
      "export const r4 = Effect.succeed(1).pipe(Effect.catchCause(() => Effect.succeed(0)));",
      'export class Key extends Context.Service<Key, { readonly ok: boolean }>()("other/Key") {}',
    ],
    rules: {
      "typescript(no-restricted-types)": 1,
      "effect-af(no-module-mutable-state)": 2,
      [RESTRICTED]: 4,
      "effecttsgo(deterministic-keys)": 1,
    },
  },
  {
    path: "packages/w/src/names.ts",
    code: [
      'import { AsyncLocalStorage } from "node:async_hooks";',
      'import { catchCause, runPromise as exec } from "effect/Effect";',
      'import { launch } from "effect/Layer";',
      'import { z } from "zod/v4";',
      "export const all = [AsyncLocalStorage, catchCause, exec, launch, z];",
    ],
    rules: { "eslint(no-restricted-imports)": 4 },
  },
  {
    path: "packages/w/src/globals.ts",
    code: [
      "export async function load() {",
      '  return (await globalThis.fetch("https://example.com")).status;',
      "}",
    ],
    rules: { "oxc(no-async-await)": 1, "eslint(no-restricted-globals)": 1 },
  },
  // The presets of other people have these. This checks that the config keeps them.
  {
    path: "packages/w/src/presets.ts",
    code: [
      'import { Effect, Schema } from "effect";',
      'class Name extends Schema.Class<Name>("Name")({ name: Schema.String }) {}',
      "export const start = () => { Effect.succeed(1); };",
      'export const name = new Name({ name: "a" });',
      "export const parsed = Effect.try(() => 1);",
      'export const env = Effect.sync(() => process.env["A"]);',
      "export const cast = (raw: unknown) => raw as string;",
      "export const nested = Effect.gen(function* () {",
      "  try {",
      "    return yield* Effect.gen(function* () { return yield* Effect.succeed(1); });",
      "  } catch { return 0; }",
      "});",
    ],
    rules: {
      "effecttsgo(floating-effect)": 1,
      "effecttsgo(new-schema-class)": 1,
      "effecttsgo(effect-try-without-catch)": 1,
      "effecttsgo(process-env-in-effect)": 1,
      "effecttsgo(try-catch-in-effect-gen)": 1,
      "effecttsgo(nested-effect-gen-yield)": 1,
      "node(no-process-env)": 1,
      "typescript(consistent-type-assertions)": 1,
    },
  },
  {
    path: "tests/bad.test.ts",
    code: [
      'import * as Bun from "bun:test";',
      'import { mock, test } from "bun:test";',
      'import { Effect } from "effect";',
      'mock.module("./x", () => ({}));',
      'test("call", () => Effect.succeed(1));',
      'test("value", () => Effect.void);',
      'test.each([1])("row %i", () => Effect.succeed(1).pipe(Effect.asVoid));',
      'Bun.test("namespace", () => Effect.succeed(1));',
      'test("branch", () => { if (test.length > 1) { return Effect.succeed(1); } return Effect.runPromise(Effect.void); });',
    ],
    rules: { [RESTRICTED]: 1, "effect-af(test-returns-promise)": 5 },
  },
  {
    path: "packages/w/src/circle.ts",
    code: [
      'import type { B } from "./other.ts";',
      "export interface A { readonly b: B }",
    ],
    rules: { "import(no-cycle)": 1 },
  },
  {
    path: "packages/w/src/other.ts",
    code: [
      'import type { A } from "./circle.ts";',
      "export interface B { readonly a: A }",
    ],
    rules: { "import(no-cycle)": 1 },
  },
  {
    path: "packages/cli/src/main.ts",
    code: [
      'import { Effect } from "effect";',
      "export const run = () => Effect.runPromise(Effect.succeed(1));",
    ],
    rules: {},
  },
  {
    path: "tests/good.test.ts",
    code: [
      'import { test } from "bun:test";',
      'import { Effect } from "effect";',
      'test("ok", () => Effect.runPromise(Effect.succeed(1)));',
      'test("piped", () => Effect.succeed(1).pipe(Effect.runPromise));',
    ],
    rules: {},
  },
];

let workDir = "";
beforeAll(() => {
  mkdirSync(FENCE_PARENT, { recursive: true });
  workDir = mkdtempSync(join(FENCE_PARENT, "run-"));
  for (const file of [
    "tsconfig.json",
    "oxlint.config.ts",
    "tools/oxlint/effect-af.ts",
  ]) {
    mkdirSync(dirname(join(workDir, file)), { recursive: true });
    cpSync(join(ROOT, file), join(workDir, file));
  }
  for (const { path, code } of CASES) {
    mkdirSync(dirname(join(workDir, path)), { recursive: true });
    writeFileSync(join(workDir, path), code.join("\n") + "\n");
  }
});
afterAll(() => {
  if (workDir) {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("custom lint rules and config restrictions catch planted violations", () => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [
      "bun",
      "x",
      "--bun",
      "--no-install",
      "effect-tsgo",
      "oxlint",
      "-c",
      "oxlint.config.ts",
      "--no-ignore=vcs",
      "--type-aware",
      "--deny-warnings",
      "--format",
      "json",
      "packages",
      "tests",
    ],
    { cwd: workDir, stdout: "pipe", stderr: "pipe", timeout: 60_000 },
  );
  expect(exitCode, String(stderr)).not.toBe(0);
  const { diagnostics } = Schema.decodeUnknownSync(OxlintOutput)(
    JSON.parse(String(stdout)),
  );
  for (const { path, rules } of CASES) {
    const found = diagnostics
      .filter(({ filename }) => filename?.replaceAll("\\", "/") === path)
      .map(({ code }) => code);
    const counts = Object.keys(rules).map((rule) => [
      rule,
      found.filter((code) => code === rule).length,
    ]);
    expect({ path, rules: Object.fromEntries(counts) }).toEqual({
      path,
      rules,
    });
    if (counts.length === 0) {
      expect(found, path).toEqual([]);
    }
  }
}, 60_000);
