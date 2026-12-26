import { effectNative, strict } from "@effect/tsgo/oxlint-presets";
import * as Effect from "effect/Effect";
import { defineConfig, type OxlintConfig } from "oxlint";

const ban = (message: string, ...names: ReadonlyArray<string>) =>
  names.map((name) => ({ name, message }));

const BANNED_PACKAGES = [
  ...ban("Use a Context.Service.", "node:async_hooks", "async_hooks"),
  ...ban("Use Schema from effect.", "zod"),
  ...ban(
    "Use HttpClient from effect/http.",
    ...["axios", "undici", "node-fetch", "got", "superagent"],
  ),
];
const BANNED_SUBPATHS = BANNED_PACKAGES.map(({ name, message }) => ({
  group: [`${name}/**`],
  message,
}));
const BANNED_GLOBALS = [
  ...ban("Use an Effect.", "Promise"),
  ...ban("Use HttpClient from effect/http.", "fetch"),
  ...ban("Use Effect.sleep or a Schedule.", "setTimeout", "setInterval"),
  ...ban("Interrupt the fiber.", "AbortController"),
  ...ban("Use Clock or DateTime from effect.", "Date"),
];

const CATCH_CAUSE = {
  object: "Effect",
  property: "catchCause",
  message:
    "Use Effect.catchCauseIf((cause) => !Cause.hasInterruptsOnly(cause), ...).",
};
const RUN = [
  { object: "Layer", property: "launch" },
  ...Object.keys(Effect)
    .filter((name) => name.startsWith("run"))
    .map((property) => ({ object: "Effect", property })),
].map((call) => ({ ...call, message: "Only main.ts and tests can run it." }));

const SOURCES = [
  "packages/*/src/**/*.ts",
  "providers/*/{index.ts,{src,client}/**/*.ts}",
  "abilities/**/*.ts",
  ".agents/abilities/**/*.ts",
  "examples/.agents/abilities/**/*.ts",
];
const effectNativeErrors = Object.fromEntries(
  Object.keys(effectNative.rules)
    .filter(
      (rule) =>
        !rule.includes("prefer-effect-") &&
        !rule.endsWith("node-builtin-import"),
    )
    .map((rule) => [rule, "error" as const]),
);

export default defineConfig({
  options: {
    reportUnusedDisableDirectives: "error",
    typeAware: true,
    typeCheck: false,
  },
  plugins: ["import", "effecttsgo", "typescript", "node", "unicorn", "oxc"],
  jsPlugins: [{ name: "effect-af", specifier: "./tools/oxlint/effect-af.ts" }],
  categories: { correctness: "error" },
  rules: {
    ...strict.rules,
    ...effectNativeErrors,
    "effecttsgo/deterministic-keys": "error",
    "effecttsgo/effect-try-without-catch": "error",
    "effecttsgo/nested-effect-gen-yield": "error",
    "effecttsgo/new-schema-class": "error",
    "effecttsgo/effect-do-notation": "error",
    "effecttsgo/for-loop-push-to-for-each": "error",
    "effecttsgo/missed-pipeable-opportunity": "error",
    "effecttsgo/prefer-schema-tagged-error": "error",
    "effecttsgo/prefer-schema-type-property": "error",
    "effecttsgo/service-not-as-class": "error",
    "effecttsgo/strict-effect-provide": "error",
    "effecttsgo/unnecessary-arrow-block": "error",
    "effecttsgo/schema-class-missing-brand": "off",
    "effecttsgo/schema-number": "off",

    "no-unused-vars": [
      "error",
      {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
      },
    ],
    "eslint/curly": ["error", "all"],
    "eslint/no-nested-ternary": "error",
    "eslint/no-throw-literal": "error",
    "eslint/no-var": "error",
    "eslint/prefer-const": "error",
    "eslint/no-restricted-imports": [
      "error",
      { paths: BANNED_PACKAGES, patterns: BANNED_SUBPATHS },
    ],
    "node/no-process-env": "error",
    "import/no-cycle": ["error", { ignoreTypes: false }],
    "import/no-duplicates": "error",
    "import/no-mutable-exports": "error",
    "import/no-self-import": "error",
    "unicorn/filename-case": ["error", { case: "kebabCase" }],

    "typescript/ban-ts-comment": "error",
    "typescript/consistent-type-assertions": [
      "error",
      { assertionStyle: "never" },
    ],
    "typescript/no-explicit-any": "error",
    "typescript/no-misused-promises": "error",
    "typescript/no-non-null-assertion": "error",
    "typescript/no-unnecessary-type-assertion": "error",
    "typescript/no-unsafe-return": "error",
    "typescript/no-unsafe-type-assertion": "error",
    "typescript/prefer-optional-chain": "error",
    "typescript/switch-exhaustiveness-check": [
      "error",
      { considerDefaultExhaustiveForUnions: true },
    ],

    "oxc/no-accumulating-spread": "error",
  },
  overrides: [
    {
      files: SOURCES,
      rules: {
        "oxc/no-async-await": "error",
        "node/no-top-level-await": "error",
        "eslint/no-console": "error",
        "eslint/no-restricted-globals": [
          "error",
          { globals: BANNED_GLOBALS, checkGlobalObject: true },
        ],
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: [
              ...BANNED_PACKAGES,
              ...ban("Import it only in a test.", "bun:test"),
              ...ban(
                'Import it from "effect".',
                "effect/Effect",
                "effect/Layer",
              ),
            ],
            patterns: BANNED_SUBPATHS,
          },
        ],
        "eslint/no-restricted-properties": ["error", CATCH_CAUSE, ...RUN],
        "typescript/no-restricted-types": [
          "error",
          {
            types: {
              Promise: "Return an Effect, never a Promise.",
              PromiseLike: "Return an Effect, never a PromiseLike.",
            },
          },
        ],
        "eslint/complexity": ["error", 15],
        "eslint/max-lines": ["error", { max: 1000, skipBlankLines: true }],
        "eslint/max-depth": ["error", 3],
        "eslint/max-params": ["error", 5],
        "effect-af/no-module-mutable-state": "error",
      },
    },
    {
      files: ["packages/cli/src/{boot,mcp}.ts"],
      rules: { "effecttsgo/strict-effect-provide": "off" },
    },
    {
      // The start of the command. Only it, through `boot.ts`, and the tests may run an Effect.
      files: ["packages/cli/src/main.ts"],
      rules: { "eslint/no-restricted-properties": ["error", CATCH_CAUSE] },
    },
    {
      files: ["tests/**/*.ts", "{packages,providers}/*/tests/**/*.ts"],
      rules: {
        "effect-af/test-returns-promise": "error",
        "eslint/no-restricted-properties": [
          "error",
          {
            object: "mock",
            property: "module",
            message: "Provide a fresh Layer instead of mock.module.",
          },
        ],
        "require-yield": "off",
        "effecttsgo/strict-effect-provide": "off",
        "effecttsgo/deterministic-keys": "off",
        "effecttsgo/async-function": "off",
        "effecttsgo/new-promise": "off",
        "effecttsgo/global-date": "off",
        "effecttsgo/global-json": "off",
        "effecttsgo/process-env": "off",
        "effecttsgo/schema-sync": "off",
        "node/no-process-env": "off",
      },
    },
  ],
} satisfies OxlintConfig);
