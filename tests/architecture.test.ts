import { expect, test } from "bun:test";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import {
  isCallExpression,
  isExportDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportTypeNode,
  isLiteralTypeNode,
  isStringLiteral,
  SyntaxKind,
  type Node,
} from "typescript/ast";
import { API } from "typescript/async";
import {
  checkFiles,
  checkImports,
  type Dependencies,
  type Graph,
  type Import,
  type Policy,
} from "../tools/architecture.ts";
import rawPolicy from "./architecture-policy.json";

const ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const policy: Policy = rawPolicy;

const filesOf = (...patterns: ReadonlyArray<string>) =>
  patterns.flatMap((pattern) =>
    [...new Bun.Glob(pattern).scanSync({ cwd: ROOT, dot: true })].filter(
      (file) => !file.includes("node_modules/"),
    ),
  );

/** All that a package has besides its tests and what describes it. */
const sources = filesOf("{packages,providers}/**/*")
  .filter(
    (file) =>
      file !== "providers/AGENTS.md" &&
      !/^[^/]+\/[^/]+\/(?:tests\/|(?:package\.json|[A-Z]+\.md)$)/u.test(file),
  )
  .toSorted();

/** Stands for an import that only a loader can have. It leads to no file. */
const NOT_LITERAL = "./<not a literal path>";

/** The specifiers in `node`, also those of types. */
const specifiersIn = (node: Node, file: string): ReadonlyArray<string> => {
  const found = new Set<string>();
  const visit = (child: Node): void => {
    const isImport =
      isCallExpression(child) &&
      (child.expression.kind === SyntaxKind.ImportKeyword ||
        (isIdentifier(child.expression) &&
          child.expression.text === "require"));
    let specifier: Node | undefined;
    if (isImportDeclaration(child) || isExportDeclaration(child)) {
      specifier = child.moduleSpecifier;
    } else if (isImportTypeNode(child) && isLiteralTypeNode(child.argument)) {
      specifier = child.argument.literal;
    } else if (isImport) {
      specifier = child.arguments[0];
    }
    if (specifier !== undefined && isStringLiteral(specifier)) {
      found.add(specifier.text);
    } else if (isImport && !policy.loaders.includes(file)) {
      found.add(NOT_LITERAL);
    }
    child.forEachChild(visit);
  };
  visit(node);
  return [...found];
};

/** The file of this repository that an import leads to. */
const targetOf = (file: string, specifier: string): Partial<Import> => {
  try {
    const path = realpathSync(
      Bun.resolveSync(specifier, dirname(join(ROOT, file))),
    );
    const target = relative(ROOT, path);
    return target.startsWith("..") || target.includes("node_modules/")
      ? {}
      : { target };
  } catch {
    return {};
  }
};

const readGraph = async (): Promise<Graph> => {
  // The parser of TypeScript also gives the imports of types.
  const api = new API({ cwd: ROOT });
  try {
    const graph = new Map<string, ReadonlyArray<Import>>();
    for (const file of sources) {
      const path = join(ROOT, file);
      const source = await api.createSourceFile(
        path,
        readFileSync(path, "utf8"),
      );
      graph.set(
        file,
        specifiersIn(source.sourceFile, file).map((specifier) => ({
          specifier,
          ...targetOf(file, specifier),
        })),
      );
      await source.dispose();
    }
    return graph;
  } finally {
    await api.close();
  }
};

const names = Schema.optionalKey(Schema.Record(Schema.String, Schema.String));
const readPackage = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      dependencies: names,
      optionalDependencies: names,
      peerDependencies: names,
      exports: Schema.Record(Schema.String, Schema.String),
    }),
  ),
);
const packages = new Map(
  filesOf("package.json", "{packages,providers}/*/package.json").map((file) => [
    dirname(file).replace(/^\.$/u, ""),
    readPackage(readFileSync(join(ROOT, file), "utf8")),
  ]),
);
const dependencies: Dependencies = Object.fromEntries(
  [...packages].map(([folder, found]) => [
    folder,
    Object.keys({
      ...found.dependencies,
      ...found.optionalDependencies,
      ...found.peerDependencies,
    }),
  ]),
);

test("each file is in a place that has a meaning, and is not too long", () => {
  expect(checkFiles(sources, policy)).toEqual([]);
  // A glob for files leaves links out, and one can lead to a file that no rule sees.
  const links = [
    ...new Bun.Glob("{packages,providers}/**/*").scanSync({
      cwd: ROOT,
      dot: true,
      onlyFiles: false,
    }),
  ].filter(
    (path) =>
      !path.includes("node_modules") &&
      lstatSync(join(ROOT, path)).isSymbolicLink(),
  );
  expect(links).toEqual([]);
  const tooLong = sources.filter(
    (file) =>
      readFileSync(join(ROOT, file), "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "").length > policy.maxNonBlankLines,
  );
  expect(tooLong).toEqual([]);
});

test("each package imports only what it can, by a public name", async () => {
  expect(checkImports(await readGraph(), dependencies, policy)).toEqual([]);
}, 30_000);

test("the check of the imports sees each way to import", async () => {
  const api = new API({ cwd: ROOT });
  try {
    const { sourceFile } = await api.createSourceFile(
      join(ROOT, "any.ts"),
      [
        'import type { A } from "a";',
        'export * from "b";',
        'type C = import("c").C;',
        'const d = () => import("d");',
        'const e = require("e");',
        "const f = (path: string) => require(path);",
      ].join("\n"),
    );
    const found = ["a", "b", "c", "d", "e"];
    expect(specifiersIn(sourceFile, "any.ts")).toEqual([...found, NOT_LITERAL]);
    expect(specifiersIn(sourceFile, policy.loaders[0] ?? "")).toEqual(found);
  } finally {
    await api.close();
  }
});

test("TypeScript checks each portable package without Bun and Node", () => {
  const { include } = Schema.decodeUnknownSync(
    Schema.Struct({ include: Schema.Array(Schema.String) }),
  )(
    Bun.JSONC.parse(readFileSync(join(ROOT, "tsconfig.portable.json"), "utf8")),
  );
  expect(include).toEqual(policy.portable);
});

test("Suco from Git has the versions that its packages ask for", () => {
  const root = packages.get("");
  const inRoot = { ...root?.dependencies, ...root?.peerDependencies };
  for (const { dependencies: own, peerDependencies } of packages.values()) {
    const others = Object.entries({ ...own, ...peerDependencies }).filter(
      ([name, version]) => name !== "suco" && version !== "*",
    );
    expect(inRoot).toMatchObject(Object.fromEntries(others));
  }
});

test("each package has a name and an entry, and people can import it", () => {
  const root = packages.get("");
  for (const target of Object.values(root?.exports ?? {})) {
    expect(existsSync(join(ROOT, target)), target).toBe(true);
  }
  const folders = filesOf("{packages,providers}/**/*.ts").map((file) =>
    file.split("/").slice(0, 2).join("/"),
  );
  for (const folder of new Set(folders)) {
    const [kind, name = ""] = folder.split("/");
    const found = packages.get(folder);
    expect(found?.name).toBe(`@suco/${name}`);
    if (kind === "providers") {
      expect(root?.exports[`./${name}`]).toBe(`./${folder}/index.ts`);
      expect(found?.exports["."]).toBe("./index.ts");
    }
  }
});

const fixture: Policy = {
  maxNonBlankLines: 1000,
  hostBridges: [],
  loaders: [],
  portable: ["packages/core"],
  slices: {
    runs: { dir: "packages/core/src/runs", imports: [] },
    ability: { dir: "packages/core/src/ability", imports: ["runs"] },
    cli: { dir: "packages/cli/src", imports: ["ability"], isApp: true },
  },
  provider: { imports: ["ability"] },
};
const CORE = ["runs", "ability"].map(
  (name) => `packages/core/src/${name}/index.ts`,
);

test("the check of the files finds each kind of mistake", () => {
  const problemsWith = (...files: ReadonlyArray<string>) =>
    checkFiles([...CORE, ...files], fixture);
  const ability = ["index.ts", "src/a/contract.ts", "src/a/live.ts"].map(
    (path) => `providers/one/${path}`,
  );
  expect(problemsWith("packages/cli/src/any.ts", ...ability)).toEqual([]);
  expect(problemsWith("packages/new/src/index.ts")).toEqual([
    "unowned: packages/new/src/index.ts",
  ]);
  expect(problemsWith("packages/core/src/runs/helper.ts")).toEqual([
    "misplaced: packages/core/src/runs/helper.ts",
  ]);
  expect(problemsWith("packages/core/src/runs/internal/a.js")).toEqual([
    "not TypeScript: packages/core/src/runs/internal/a.js",
  ]);
  expect(problemsWith("packages/core/src/runs/internal/Aa/b.ts")).toEqual([
    "not kebab-case: packages/core/src/runs/internal/Aa/b.ts",
  ]);
  expect(
    problemsWith(...ability, "providers/one/client/helper.ts").toSorted(),
  ).toEqual([
    "misplaced: providers/one/client/helper.ts",
    "missing: providers/one/client/index.ts",
  ]);
  expect(problemsWith("providers/two/src/b/contract.ts")).toEqual([
    "missing: providers/two/index.ts",
    "missing: providers/two/src/b/live.ts",
  ]);
  expect(
    checkFiles(CORE, { ...fixture, portable: ["providers/gone"] }),
  ).toEqual(["missing: providers/gone"]);
});

const CONTRACT = "providers/one/src/a/contract.ts";
const LIVE = "providers/one/src/a/live.ts";
const CLIENT = "providers/one/client/index.ts";
const PRIVATE = "providers/one/client/internal/http.ts";
const OTHER = "providers/two/index.ts";
const [RUNS = "", ABILITY = ""] = CORE;

test.each<[string, string, string, string | undefined]>([
  // Allowed.
  ["", ABILITY, "../runs/index.ts", RUNS],
  ["", LIVE, "./contract.ts", CONTRACT],
  ["", LIVE, "../../client/index.ts", CLIENT],
  ["", "providers/one/src/b/live.ts", "../a/contract.ts", CONTRACT],
  ["", "providers/one/index.ts", "./src/a/live.ts", LIVE],
  ["", "providers/one/index.ts", "./client/index.ts", CLIENT],
  ["", LIVE, "suco", ABILITY],
  ["", LIVE, "suco/two", OTHER],
  ["", "packages/cli/src/a.ts", "suco/two", OTHER],
  ["", "packages/cli/src/a.ts", "suco/package.json", "package.json"],
  ["", LIVE, "node:path", undefined],
  ["", LIVE, "effect/http", undefined],
  // Not allowed.
  ["runs cannot use ability", RUNS, "../ability/index.ts", ABILITY],
  ["one cannot use runs", LIVE, "suco/runs", RUNS],
  [
    "private",
    ABILITY,
    "../runs/internal/run.ts",
    "packages/core/src/runs/internal/run.ts",
  ],
  ["private", "providers/one/src/b/live.ts", "../a/live.ts", LIVE],
  ["private", LIVE, "../../client/internal/http.ts", PRIVATE],
  ["private", PRIVATE, "../../src/a/contract.ts", CONTRACT],
  ["private", "providers/one/index.ts", "./client/internal/http.ts", PRIVATE],
  [
    "private",
    "providers/one/index.ts",
    "./src/a/b.ts",
    "providers/one/src/a/b.ts",
  ],
  ["path to another package", LIVE, "../../../two/index.ts", OTHER],
  ["own public name", LIVE, "suco/one", "providers/one/index.ts"],
  ["unowned", LIVE, "suco/package.json", "package.json"],
  ["unowned", "packages/cli/src/a.ts", "../../../package.json", "package.json"],
  ["not portable", ABILITY, "node:path", undefined],
  ["not portable", ABILITY, "bun", undefined],
  ["not in this repository", LIVE, "./gone.ts", undefined],
  ["not in this repository", LIVE, "suco/gone", undefined],
  ["absolute path", LIVE, "/etc/passwd", undefined],
  ["absolute path", "packages/cli/src/a.ts", "file:///suco/a.ts", PRIVATE],
])("the check of the imports says '%s'", (problem, file, specifier, target) => {
  const found = target === undefined ? { specifier } : { specifier, target };
  const problems = checkImports(
    new Map([[file, [found]]]),
    {
      "": ["effect"],
      "packages/core": [],
      "packages/cli": [],
      "providers/one": [],
    },
    fixture,
  ).filter((text) => !text.startsWith("not in the package.json"));
  expect(problems).toEqual(
    problem === "" ? [] : [`${problem}: ${file} -> ${specifier}`],
  );
});

test("the check of the imports finds a circle and wrong dependencies", () => {
  expect(
    checkImports(
      new Map([
        [LIVE, [{ specifier: "./contract.ts", target: CONTRACT }]],
        [
          CONTRACT,
          [
            { specifier: "./live.ts", target: LIVE },
            { specifier: "@scope/a/b" },
          ],
        ],
      ]),
      { "": [], "providers/one": ["left-over"] },
      fixture,
    ),
  ).toEqual([
    `cycle: ${LIVE} -> ${CONTRACT} -> ${LIVE}`,
    `not in the package.json of its package: ${CONTRACT} -> @scope/a/b`,
    `not in the root package.json: ${CONTRACT} -> @scope/a/b`,
    "unused dependency: providers/one left-over",
  ]);
});

test("the paths in the documentation exist", () => {
  const PATH =
    /(?:`|\]\()(?:bun |(?:\.\.\/)+)?((?:src|packages|providers|tests|tools)\/[^`\s)#:]+)/gu;
  const missing = filesOf(
    "*.md",
    "{packages,providers}/**/*.md",
    ".guides/effect/**/*.md",
    "skills/**/*.md",
  ).flatMap((doc) =>
    [...readFileSync(join(ROOT, doc), "utf8").matchAll(PATH)]
      .map(([, path = ""]) => path)
      .filter((path) => !/[<*{]/u.test(path) && !existsSync(join(ROOT, path)))
      .map((path) => `${doc}: ${path}`),
  );
  expect(missing).toEqual([]);
});
