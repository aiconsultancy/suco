import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

const [RUNS, STATE, ABILITY, CATALOGUE, SHARING, COMMANDS, HTTP, HIDE] = [
  "packages/core/src/runs",
  "packages/core/src/state",
  "packages/core/src/ability",
  "packages/core/src/catalogue",
  "packages/core/src/sharing",
  "packages/core/src/commands",
  "packages/core/src/http",
  "packages/core/src/hide",
] as const;
const LOCAL = "packages/local/src";
const SERVICES = "packages/core/src/services";
const DAEMON = "packages/daemon/src";
const LIBRARY = "packages/library/src";
const WORKFLOWS = "packages/workflows/src";
const PROVIDERS = "providers";

/** What each part can use of the others. A part that is not here is a mistake. */
const CAN_USE: Readonly<Record<string, ReadonlyArray<string>>> = {
  [RUNS]: [],
  [STATE]: [],
  [ABILITY]: [HIDE, RUNS, STATE],
  [CATALOGUE]: [ABILITY],
  [SHARING]: [ABILITY],
  [COMMANDS]: [],
  [HTTP]: [],
  [HIDE]: [],
  [LOCAL]: [RUNS, STATE],
  [SERVICES]: [],
  [DAEMON]: [SERVICES, COMMANDS, ABILITY, RUNS, CATALOGUE, LIBRARY],
  [LIBRARY]: [ABILITY, SHARING, WORKFLOWS, SERVICES],
  "packages/alchemy/src": [ABILITY, RUNS, STATE],
  [WORKFLOWS]: [ABILITY],
  "packages/cli/src": [
    DAEMON,
    SERVICES,
    ABILITY,
    CATALOGUE,
    COMMANDS,
    HIDE,
    HTTP,
    RUNS,
    STATE,
    LOCAL,
    LIBRARY,
    PROVIDERS,
    "package.json",
  ],
  [PROVIDERS]: [ABILITY, COMMANDS, HTTP, RUNS, SHARING, PROVIDERS],
};

/** Only this file loads code that the user has, so only it has no fixed path. */
const LOADER = "packages/library/src/internal/modules.ts";

const NAME = "[a-z][a-z0-9-]*";
const SLICE = `(?:index|service|errors|schemas|internal/${NAME})`;
const PLACES = [
  `packages/core/src/${NAME}/${SLICE}`,
  `packages/(?:alchemy|daemon|library|local|workflows)/src/${SLICE}`,
  `packages/cli/src/${NAME}`,
  `providers/${NAME}/(?:index|client/${SLICE}|src/${NAME}/${NAME})`,
].map((place) => new RegExp(`^${place}\\.ts$`, "u"));
const hasPlace = (file: string) => PLACES.some((place) => place.test(file));

const { include: portable } = Schema.decodeUnknownSync(
  Schema.Struct({ include: Schema.Array(Schema.String) }),
)(Bun.JSONC.parse(read("tsconfig.portable.json")));

const names = Schema.optionalKey(Schema.Record(Schema.String, Schema.String));
const root = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      dependencies: names,
      peerDependencies: names,
      exports: Schema.Record(Schema.String, Schema.String),
    }),
  ),
)(read("package.json"));
const dependencies = Object.keys({
  ...root.dependencies,
  ...root.peerDependencies,
});

const packageOf = (file: string) => file.split("/").slice(0, 2).join("/");
const partOf = (file: string) =>
  Object.keys(CAN_USE).find((part) => file.startsWith(`${part}/`)) ?? file;
/** The folder whose other files can use all of a file, also what is private. */
const homeOf = (file: string) =>
  /^providers\/[^/]+\/(?:client|src\/[^/]+)/u.exec(file)?.[0] ??
  (file.startsWith("providers/") ? packageOf(file) : partOf(file));

/** The file in this repository that an import leads to, if there is one. */
const targetOf = (file: string, specifier: string) => {
  try {
    const path = Bun.resolveSync(specifier, dirname(join(ROOT, file)));
    const target = relative(ROOT, path);
    return /^\.\.|^[a-z]+:|node_modules\//u.test(target) ? undefined : target;
  } catch {
    return undefined;
  }
};

/** What is wrong with an import, if it is not right. */
const problemWith = (file: string, specifier: string): string | undefined => {
  const isPath = specifier.startsWith(".");
  const [scope = "", name = ""] = specifier.split("/");
  const npm = scope.startsWith("@") ? `${scope}/${name}` : scope;
  if (!isPath && npm !== "suco") {
    const isRuntime = /^(?:bun|node)(?::|$)/u.test(specifier);
    const needsBun = isRuntime || npm.endsWith("-bun");
    if (needsBun && portable.includes(packageOf(file))) {
      return "not portable";
    }
    return isRuntime || dependencies.includes(npm)
      ? undefined
      : "not in package.json";
  }
  const target = targetOf(file, specifier);
  if (target === undefined) {
    return "not in this repository";
  }
  if (isPath !== (packageOf(file) === packageOf(target))) {
    return "not the right name";
  }
  const [from, to] = [partOf(file), partOf(target)];
  if (from !== to && !CAN_USE[from]?.includes(to)) {
    return "not allowed";
  }
  const isPublic =
    /^(?!.*\/internal\/).*\/(?:index|service|contract)\.ts$/u.test(target) ||
    (/^providers\/[^/]+\/index\.ts$/u.test(file) && target.endsWith("/run.ts"));
  return isPath && homeOf(file) !== homeOf(target) && !isPublic
    ? "private"
    : undefined;
};

const filesOf = (pattern: string) =>
  Array.from(new Bun.Glob(pattern).scanSync({ cwd: ROOT, dot: true })).filter(
    (file) => !file.includes("node_modules/"),
  );
const sources = filesOf("{packages,providers}/**/*").filter(
  (file) => !/^[^/]+\/[^/]+\/tests\/|\.md$/u.test(file),
);

/** The path in each import, also of types. `$` is in the text of a new ability. */
const importsIn = (text: string) =>
  [
    ...text.matchAll(
      /(?:\bfrom |^import |\b(?:import|require)\()"([^"$]+)"/gmu,
    ),
  ].map(([, specifier = ""]) => specifier);

test("each file is in a place that has a meaning", () => {
  expect(sources.filter((file) => !hasPlace(file))).toEqual([]);
  const wrong = [
    "packages/new/index.ts",
    "packages/core/src/runs/helper.ts",
    "packages/core/src/runs/internal/a.js",
    "packages/library/src/internal/Aa/b.ts",
    "providers/one/helper.ts",
    "providers/one/client/helper.ts",
  ];
  expect(wrong.filter(hasPlace)).toEqual([]);
  const gone = portable.filter((folder) => !existsSync(join(ROOT, folder)));
  expect(gone).toEqual([]);
});

test("each part imports only what it can, by a public name", () => {
  const problems = sources.flatMap((file) =>
    importsIn(read(file)).flatMap((specifier) => {
      const problem = problemWith(file, specifier);
      return problem === undefined ? [] : `${problem}: ${file} -> ${specifier}`;
    }),
  );
  expect(problems).toEqual([]);
  const loaders = sources.filter((file) =>
    /\b(?:import|require)\((?!")/u.test(read(file)),
  );
  expect(loaders).toEqual([LOADER]);
});

test("the check of the imports sees each way to import", () => {
  const text = `import type { A } from "a";
import "b";
export * from "c";
type D = import("d").D;
const e = () => import("e");
const f = require("f");`;
  expect(importsIn(text)).toEqual(["a", "b", "c", "d", "e", "f"]);
});

const RUNS_OF = "providers/history/src/inspect-runs/run.ts";
const CLIENT = "providers/hosts/client/service.ts";
const START = "packages/cli/src/main.ts";
test.each([
  ["not allowed", `${RUNS}/index.ts`, "../ability/index.ts"],
  ["not allowed", RUNS_OF, "suco/state"],
  ["not allowed", RUNS_OF, "suco/package.json"],
  ["not allowed", "packages/new/src/index.ts", "suco"],
  ["private", `${ABILITY}/service.ts`, "../runs/schemas.ts"],
  ["private", RUNS_OF, "../read-results/run.ts"],
  [
    "private",
    "providers/hosts/src/ping-host/run.ts",
    "../../client/schemas.ts",
  ],
  ["private", "providers/hosts/index.ts", "./client/schemas.ts"],
  ["not the right name", RUNS_OF, "../../../files/index.ts"],
  ["not the right name", RUNS_OF, "suco/history"],
  ["not the right name", START, "../../../package.json"],
  ["not portable", `${ABILITY}/service.ts`, "node:path"],
  ["not portable", RUNS_OF, "bun"],
  ["not portable", RUNS_OF, "@effect/platform-bun/BunFileSystem"],
  ["not in this repository", RUNS_OF, "./gone.ts"],
  ["not in this repository", RUNS_OF, "suco/gone"],
  ["not in package.json", START, "@scope/a/b"],
  ["not in package.json", START, "/etc/passwd"],
  [undefined, RUNS_OF, "../read-results/contract.ts"],
  [undefined, CLIENT, "effect/http"],
  [undefined, START, "suco/package.json"],
])("the check of the imports says '%s': %s -> %s", (problem, file, path) => {
  expect(problemWith(file, path)).toBe(problem);
});

test("people can import each entry and each provider", () => {
  for (const target of Object.values(root.exports)) {
    expect(existsSync(join(ROOT, target)), target).toBe(true);
  }
  for (const index of sources.filter((f) => /^[^/]+\/[^/]+\/index/u.test(f))) {
    expect(root.exports[`./${index.split("/")[1] ?? ""}`]).toBe(`./${index}`);
  }
});

test("the paths in the documentation exist", () => {
  const PATH =
    /(?:`|\]\()(?:bun |(?:\.\.\/)+)?((?:src|packages|providers|tests|tools)\/[^`\s)#:]+)/gu;
  const docs = [
    "*.md",
    "{packages,providers,skills}/**/*.md",
    ".guides/effect/**/*.md",
  ].flatMap(filesOf);
  expect(docs).toContain("providers/AGENTS.md");
  const missing = docs.flatMap((doc) =>
    [...read(doc).matchAll(PATH)]
      .map(([, path = ""]) => path)
      .filter((path) => !/[<*{]/u.test(path) && !existsSync(join(ROOT, path)))
      .map((path) => `${doc}: ${path}`),
  );
  expect(missing).toEqual([]);
});
