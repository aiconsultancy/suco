import { effectNative, strict } from "@effect/tsgo/oxlint-presets";
import { defineConfig, type OxlintConfig } from "oxlint";
import policy from "./tests/architecture-policy.json" with { type: "json" };

const BANNED_PACKAGES = [
  ...["node:async_hooks", "async_hooks"].map((name) => ({
    name,
    message:
      "AsyncLocalStorage is forbidden; use Context.Service / Context.Reference.",
  })),
  { name: "zod", message: "Use Effect Schema instead of zod." },
  ...["axios", "undici", "node-fetch", "got", "superagent"].map((name) => ({
    name,
    message:
      "Use HttpClient from effect/http instead of a third-party HTTP client.",
  })),
];
const BANNED_SUBPATHS = BANNED_PACKAGES.map(({ name, message }) => ({
  group: [`${name}/**`],
  message,
}));

const SOURCES = [
  "packages/*/src/**/*.ts",
  "providers/*/{index.ts,{src,client}/**/*.ts}",
];
const RUN_METHODS = [
  "runPromise",
  "runPromiseExit",
  "runPromiseWith",
  "runPromiseExitWith",
  "runSync",
  "runSyncExit",
  "runSyncWith",
  "runSyncExitWith",
  "runFork",
  "runForkWith",
  "runCallback",
  "runCallbackWith",
];
const CATCH_CAUSE_BAN = {
  object: "Effect",
  property: "catchCause",
  message:
    "Use Effect.catchCauseIf((cause) => !Cause.hasInterruptsOnly(cause), ...).",
};
const BANNED_SRC_GLOBALS = [
  {
    name: "Promise",
    message: "Use Effect instead of raw Promise in a package.",
  },
  {
    name: "fetch",
    message: "Use HttpClient from effect/http instead of raw fetch.",
  },
  {
    name: "setTimeout",
    message: "Use Effect.sleep or Schedule instead of setTimeout.",
  },
  {
    name: "setInterval",
    message: "Use Effect.repeat + Schedule instead of setInterval.",
  },
  {
    name: "AbortController",
    message: "Use fiber interruption instead of AbortController.",
  },
  {
    name: "Date",
    message: "Use Clock / DateTime from effect instead of Date.",
  },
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
  ignorePatterns: [
    ".agents/skills/**",
    ".claude/**",
    ".codex/**",
    ".cursor/**",
    ".git/**",
    ".local/**",
    ".opencode/**",
    "coverage/**",
    "dist/**",
    "node_modules/**",
    "tests/.effect-fence-tmp/**",
  ],
  rules: {
    ...strict.rules,
    ...effectNativeErrors,
    "effecttsgo/deterministic-keys": "error",
    "effecttsgo/effect-do-notation": "error",
    "effecttsgo/for-loop-push-to-for-each": "error",
    "effecttsgo/missed-pipeable-opportunity": "error",
    "effecttsgo/prefer-schema-tagged-error": "error",
    "effecttsgo/prefer-schema-type-property": "error",
    "effecttsgo/service-not-as-class": "error",
    "effecttsgo/strict-effect-provide": "error",
    "effecttsgo/unnecessary-arrow-block": "error",
    "effecttsgo/any-unknown-in-error-context": "error",
    "effecttsgo/no-static-layer-on-service": "off",
    "effecttsgo/schema-class-missing-brand": "off",
    "effecttsgo/schema-number": "off",
    "effecttsgo/prefer-unsafe-constructor": "off",
    "effecttsgo/scope-in-layer-effect": "off",
    "effecttsgo/effect-succeed-with-undefined": "off",
    "effecttsgo/fail-cause-to-constructor": "off",
    "effecttsgo/flat-map-conditional-to-filter-or-fail": "off",
    "effecttsgo/flat-map-identity-to-flatten": "off",
    "effecttsgo/flat-map-map-to-zip-with": "off",
    "effecttsgo/flat-map-provide-service-to-provide-service-effect": "off",
    "effecttsgo/manual-metric-tap-to-track": "off",
    "effecttsgo/map-const-to-as": "off",
    "effecttsgo/map-some-catch-no-such-element": "off",
    "effecttsgo/match-boolean-to-is-success": "off",
    "effecttsgo/match-to-result-or-option": "off",
    "effecttsgo/on-exit-failure-to-on-error": "off",
    "effecttsgo/option-match-boolean-to-predicate": "off",
    "effecttsgo/option-match-to-combinator": "off",
    "effecttsgo/result-match-to-from-result": "off",
    "effecttsgo/suspend-fail-to-fail-sync": "off",

    "no-unused-vars": [
      "error",
      {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
      },
    ],
    "no-useless-escape": "error",
    "require-yield": "off",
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

    "typescript/await-thenable": "error",
    "typescript/ban-ts-comment": "error",
    "typescript/consistent-type-assertions": [
      "error",
      { assertionStyle: "never" },
    ],
    "typescript/no-array-delete": "error",
    "typescript/no-base-to-string": "error",
    "typescript/no-duplicate-enum-values": "error",
    "typescript/no-duplicate-type-constituents": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-extra-non-null-assertion": "error",
    "typescript/no-floating-promises": "error",
    "typescript/no-for-in-array": "error",
    "typescript/no-implied-eval": "error",
    "typescript/no-meaningless-void-operator": "error",
    "typescript/no-misused-promises": "error",
    "typescript/no-misused-spread": "error",
    "typescript/no-non-null-assertion": "error",
    "typescript/no-redundant-type-constituents": "error",
    "typescript/no-this-alias": "error",
    "typescript/no-unnecessary-type-assertion": "error",
    "typescript/no-unsafe-declaration-merging": "error",
    "typescript/no-unsafe-return": "error",
    "typescript/no-unsafe-type-assertion": "error",
    "typescript/no-unsafe-unary-minus": "error",
    "typescript/no-useless-empty-export": "error",
    "typescript/no-wrapper-object-types": "error",
    "typescript/prefer-as-const": "error",
    "typescript/prefer-namespace-keyword": "error",
    "typescript/prefer-optional-chain": "error",
    "typescript/require-array-sort-compare": "error",
    "typescript/restrict-template-expressions": "error",
    "typescript/switch-exhaustiveness-check": [
      "error",
      { considerDefaultExhaustiveForUnions: true },
    ],
    "typescript/triple-slash-reference": "error",
    "typescript/unbound-method": "error",

    "oxc/no-accumulating-spread": "error",
    "unicorn/no-new-array": "error",
    "unicorn/no-useless-fallback-in-spread": "error",
    "unicorn/no-useless-length-check": "error",
    "unicorn/no-useless-spread": "error",
    "unicorn/prefer-string-starts-ends-with": "error",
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
          { globals: BANNED_SRC_GLOBALS, checkGlobalObject: true },
        ],
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: [
              ...BANNED_PACKAGES,
              { name: "bun:test", message: "Import bun:test only in a test." },
              {
                name: "effect/Effect",
                importNames: [...RUN_METHODS, "catchCause"],
                message:
                  "Use Effect.run* only in hostBridges; use Effect.catchCauseIf.",
              },
              {
                name: "effect/Layer",
                importNames: ["launch"],
                message: "Call Layer.launch only in declared hostBridges.",
              },
            ],
            patterns: BANNED_SUBPATHS,
          },
        ],
        "eslint/no-restricted-properties": [
          "error",
          CATCH_CAUSE_BAN,
          {
            object: "Layer",
            property: "launch",
            message: "Call Layer.launch only in hostBridges.",
          },
          ...RUN_METHODS.map((property) => ({
            object: "Effect",
            property,
            message: "Call Effect.run* only in declared hostBridges or tests.",
          })),
        ],
        "eslint/complexity": ["error", 15],
        "eslint/max-lines": ["error", { max: 1000, skipBlankLines: true }],
        "eslint/max-depth": ["error", 3],
        "eslint/max-params": ["error", 5],
        "effect-af/no-module-mutable-state": "error",
      },
    },
    {
      files: [
        "packages/*/src/service.ts",
        "packages/core/src/*/service.ts",
        "providers/*/client/service.ts",
      ],
      rules: {
        "typescript/no-restricted-types": [
          "error",
          {
            types: {
              Promise: "Service contracts must return Effect, never Promise.",
              PromiseLike:
                "Service contracts must return Effect, never PromiseLike.",
            },
          },
        ],
      },
    },
    {
      files: ["packages/cli/src/**/*.ts"],
      rules: { "effecttsgo/strict-effect-provide": "off" },
    },
    {
      files: policy.hostBridges,
      rules: { "eslint/no-restricted-properties": ["error", CATCH_CAUSE_BAN] },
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
        "effecttsgo/strict-effect-provide": "off",
        "effecttsgo/deterministic-keys": "off",
        "effecttsgo/async-function": "off",
        "effecttsgo/new-promise": "off",
        "effecttsgo/global-console": "off",
        "effecttsgo/global-date": "off",
        "effecttsgo/global-json": "off",
        "effecttsgo/global-timers": "off",
        "effecttsgo/process-env": "off",
        "effecttsgo/schema-sync": "off",
        "node/no-process-env": "off",
      },
    },
    {
      files: ["tools/**/*.ts"],
      rules: {
        "effecttsgo/strict-effect-provide": "off",
        "effecttsgo/async-function": "off",
        "effecttsgo/global-console": "off",
        "effecttsgo/global-date": "off",
        "effecttsgo/global-json": "off",
        "effecttsgo/process-env": "off",
        "effecttsgo/schema-sync": "off",
        "effecttsgo/global-error-in-effect-failure": "off",
        "effecttsgo/any-unknown-in-error-context": "off",
        "node/no-process-env": "off",
      },
    },
  ],
} satisfies OxlintConfig);
