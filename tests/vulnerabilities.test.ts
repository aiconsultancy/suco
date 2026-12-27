import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "suco-vulnerable-")));
const project = join(home, "project");

/**
 * An osv-scanner 2.8.1. `known` has what OSV knows, with the versions that have it, and `files` has the packages
 * that it finds in a folder. The forms are those of the real program with a real project, in December 2026.
 */
const SCANNER = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const { known, files, ignored = [], said = "", code } = JSON.parse(readFileSync(process.env.FAKES + "/world", "utf8"));
appendFileSync(process.env.FAKES + "/calls", JSON.stringify(args) + "\\n");
if (said === "waits") await Bun.sleep(60_000);
const list = args.find((arg) => arg.startsWith("--lockfile=osv-scanner:"))?.slice(23);
const sources = list
  ? [{ path: list, packages: JSON.parse(readFileSync(list, "utf8")).results[0].packages.map((one) => one.package) }]
  : Object.entries(files).filter(([path]) => args.includes("--no-ignore") || !ignored.includes(path)).map(([path, packages]) => ({ path: process.cwd() + "/" + path, packages }))
    // A file of the project can hide all of a lock file, and name the servers for what comes with a package.
    .filter(({ path }) => args.some((arg) => arg.startsWith("--config=")) || !existsSync(path.replace(/[^/]*$/, "osv-scanner.toml")));
if (!args.includes("--no-resolve") && sources.some(({ path }) => path.endsWith("pom.xml"))) appendFileSync(process.env.FAKES + "/calls", "a server of the project\\n");
let isBad = false;
const results = sources.map(({ path, packages }) => ({
  source: { path, type: "lockfile" },
  packages: packages.map(({ groups, ...one }) => {
    // It changes the names of PyPI.
    const name = one.ecosystem === "PyPI" ? one.name.toLowerCase() : one.name;
    const all = known.filter((each) => each.name === name && each.versions.includes(one.version));
    isBad ||= all.length > 0;
    return {
      package: { ...one, name, purl: "pkg:x" },
      ...(groups ? { dependency_groups: groups } : {}),
      ...(all.length > 0 ? {
        groups: all.map(({ ids, score = "" }) => ({ ids: ids.filter((id) => !id.startsWith("CVE")), aliases: ids, max_severity: score })),
        vulnerabilities: all.flatMap(({ ids, word, fixed = [], name, type = "SEMVER", summary }) => ids.filter((id) => !id.startsWith("CVE")).map((id) => ({
          id, summary: id.startsWith("PYSEC") ? undefined : summary ?? "About " + id, details: "Long",
          affected: [
            { package: { name: "another", ecosystem: one.ecosystem }, ranges: [{ type, events: [{ introduced: "0" }, { fixed: "99.0.0" }] }] },
            { package: { name, ecosystem: one.ecosystem }, ranges: [
              { type: "GIT", events: [{ introduced: "0" }, { fixed: "98c0ffee" }] },
              ...fixed.map((version) => ({ type, events: [{ introduced: "0" }, { fixed: version }] })),
            ] },
          ],
          database_specific: word ? { severity: word } : null,
        }))),
      } : {}),
    };
  }),
}));
if (said) console.error(said);
if (!list && code) process.exit(code);
console.log(JSON.stringify({ results, experimental_config: {} }));
process.exit(isBad ? 1 : 0);
`;

interface Known {
  readonly name: string;
  readonly versions: ReadonlyArray<string>;
  readonly ids: ReadonlyArray<string>;
  readonly score?: string;
  readonly word?: string;
  readonly fixed?: ReadonlyArray<string>;
}
interface World {
  readonly known?: ReadonlyArray<Known>;
  readonly files?: Readonly<Record<string, ReadonlyArray<object>>>;
  /** Those of the files that a `.gitignore` names. */
  readonly ignored?: ReadonlyArray<string>;
  readonly said?: string;
  readonly code?: number;
}
const put = ({ known = [], files = {}, ...more }: World) =>
  writeFileSync(join(home, "world"), JSON.stringify({ known, files, ...more }));
const npm = (
  name: string,
  version: string,
  groups?: ReadonlyArray<string>,
) => ({
  name,
  version,
  ecosystem: "npm",
  groups,
});
const write = (file: string, content: unknown) => {
  mkdirSync(dirname(join(project, file)), { recursive: true });
  writeFileSync(join(project, file), JSON.stringify(content));
};
const calls = () =>
  readFileSync(join(home, "calls"), "utf8").split("\n").slice(0, -1);

let versions: Readonly<Record<string, ReadonlyArray<object>>> = {};
let asked: Array<string> = [];
const server = Bun.serve({
  port: 0,
  fetch: (request) => {
    const path = new URL(request.url).pathname;
    asked.push(path);
    const found = versions[path];
    return found
      ? Response.json({ packageKey: {}, versions: found })
      : new Response("package not found\n", { status: 404 });
  },
});
const published = (...all: ReadonlyArray<string>) =>
  all.map((version) => newest(version));
const newest = (version: string, more: object = {}) => ({
  versionKey: { system: "NPM", name: "x", version },
  publishedAt: "2026-04-01T21:01:20Z",
  isDefault: true,
  isDeprecated: false,
  deprecatedReason: "",
  ...more,
});

beforeAll(() => {
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin", "osv-scanner"), SCANNER, { mode: 0o755 });
  addFor(home, "vulnerabilities");
});
beforeEach(() => {
  rmSync(project, { recursive: true, force: true });
  mkdirSync(project);
  writeFileSync(join(home, "calls"), "");
  put({});
  versions = {};
  asked = [];
});
afterAll(async () => {
  await server.stop(true);
  rmSync(home, { recursive: true, force: true });
});

const run = async (
  name: string,
  input: object,
  { suco = here, speed = 1, path = join(home, "bin") } = {},
) => {
  const env = {
    PATH: path,
    FAKES: home,
    DEPS_DEV_URL: `http://127.0.0.1:${String(server.port)}`,
  };
  const options = { folder: home, speed, env };
  return (await runAbility(name, input, options, suco)).output;
};
const find = (input: object = {}, more = {}) =>
  run("find-vulnerable-packages", { folder: project, ...input }, more);
const check = (input: object, more = {}) =>
  run("check-package-safety", { ecosystem: "npm", ...input }, more);
const failure = (reason: string) => ({
  error: { _tag: "ScanFailed", reason: expect.stringContaining(reason) },
});

const LODASH: ReadonlyArray<Known> = [
  {
    name: "lodash",
    versions: ["4.17.15"],
    ids: ["CVE-2020-8203", "GHSA-p6mc-m468-83gw"],
    score: "7.4",
    word: "CRITICAL",
    fixed: ["4.17.19"],
  },
  {
    name: "lodash",
    versions: ["4.17.15", "4.17.19"],
    ids: ["CVE-2021-23337", "GHSA-35jh-r3h4-6jhm"],
    score: "5.3",
    fixed: ["4.17.21"],
  },
  // It is only in the version that fixes the others.
  {
    name: "lodash",
    versions: ["4.17.21"],
    ids: ["GHSA-new"],
    word: "LOW",
    fixed: ["4.18.0"],
  },
];

test("each package has one version that fixes all, and the direct dependencies that bring it", async () => {
  write("web/package-lock.json", {
    lockfileVersion: 3,
    packages: {
      "": {
        dependencies: {
          lodash: "4.17.15",
          old: "npm:lodash@4.17.15",
          mkdirp: "0.5.1",
          a: "1",
        },
        devDependencies: { b: "1" },
      },
      "apps/api": { name: "api", dependencies: { c: "1" } },
      "node_modules/api": { resolved: "apps/api", link: true },
      "node_modules/lodash": { version: "4.17.15" },
      "node_modules/old": { name: "lodash", version: "4.17.15" },
      "node_modules/mkdirp": {
        version: "0.5.1",
        dependencies: { minimist: "0.0.8" },
      },
      "node_modules/minimist": { version: "0.0.8" },
      "node_modules/a": { version: "1.0.0", dependencies: { deep: "1" } },
      "node_modules/deep": {
        version: "1.0.0",
        dependencies: { a: "1", evil: "1" },
      },
      "node_modules/evil": { version: "1.0.0" },
      // This one has its own version, and the one above has nothing wrong.
      "node_modules/b": {
        version: "1.0.0",
        dependencies: { minimist: "1.2.8", lodash: "npm:lodash-es@4.17.15" },
      },
      "node_modules/b/node_modules/minimist": { version: "1.2.8" },
      "node_modules/b/node_modules/lodash": {
        name: "lodash-es",
        version: "4.17.15",
      },
      "apps/api/node_modules/c": {
        version: "1.0.0",
        dependencies: { minimist: "0.0.8" },
      },
    },
  });
  versions = {
    "/v3/systems/npm/packages/lodash": published("4.17.21", "4.18.0"),
    "/v3/systems/npm/packages/minimist": published("0.2.4", "1.2.6"),
  };
  put({
    known: [
      ...LODASH,
      {
        name: "minimist",
        versions: ["0.0.8"],
        ids: ["GHSA-xvch-5gv4-984h"],
        score: "9.8",
        fixed: ["1.2.6", "0.2.4"],
      },
      { name: "evil", versions: ["1.0.0"], ids: ["MAL-2024-1"] },
      { name: "flask", versions: ["1.0"], ids: ["PYSEC-1"] },
    ],
    files: {
      "web/package-lock.json": [
        npm("lodash", "4.17.15"),
        npm("minimist", "0.0.8", ["dev"]),
        npm("minimist", "1.2.8"),
        npm("evil", "1.0.0"),
      ],
      "requirements.txt": [
        { name: "flask", version: "1.0", ecosystem: "PyPI" },
      ],
    },
  });
  expect(await find({}, { suco: asProgram })).toEqual({
    lockFiles: ["web/package-lock.json", "requirements.txt"],
    packages: 5,
    vulnerable: [
      {
        name: "evil",
        version: "1.0.0",
        lockFile: "web/package-lock.json",
        groups: [],
        broughtBy: ["a"],
        malware: true,
        vulnerabilities: 1,
        worst: [
          {
            ids: ["MAL-2024-1"],
            severity: "unknown",
            summary: "About MAL-2024-1",
          },
        ],
        fix: null,
      },
      {
        name: "minimist",
        version: "0.0.8",
        lockFile: "web/package-lock.json",
        groups: ["dev"],
        broughtBy: ["c", "mkdirp"],
        malware: false,
        vulnerabilities: 1,
        worst: [
          {
            ids: ["GHSA-xvch-5gv4-984h"],
            severity: "critical",
            summary: "About GHSA-xvch-5gv4-984h",
          },
        ],
        fix: { version: "0.2.4", left: 0, published: true },
      },
      {
        name: "lodash",
        version: "4.17.15",
        lockFile: "web/package-lock.json",
        groups: [],
        broughtBy: ["lodash", "old"],
        malware: false,
        vulnerabilities: 2,
        worst: [
          {
            ids: ["CVE-2020-8203", "GHSA-p6mc-m468-83gw"],
            severity: "high",
            summary: "About GHSA-p6mc-m468-83gw",
          },
          {
            ids: ["CVE-2021-23337", "GHSA-35jh-r3h4-6jhm"],
            severity: "moderate",
            summary: "About GHSA-35jh-r3h4-6jhm",
          },
        ],
        fix: { version: "4.18.0", left: 0, published: true },
      },
      {
        name: "flask",
        version: "1.0",
        lockFile: "requirements.txt",
        groups: [],
        broughtBy: null,
        malware: false,
        vulnerabilities: 1,
        worst: [{ ids: ["PYSEC-1"], severity: "unknown", summary: "" }],
        fix: null,
      },
    ],
    found: 4,
    more: false,
    problems: [
      "requirements.txt does not say what its packages need, so nobody looked at that",
    ],
  });
  const all = calls();
  expect(all).toHaveLength(3);
  expect(all[0]).toBe(
    JSON.stringify([
      "scan",
      "source",
      "--format=json",
      "--verbosity=error",
      "--all-packages",
      "--no-call-analysis=all",
      "--no-resolve",
      "--config=/dev/null",
      "--no-ignore",
      "--recursive",
      ".",
    ]),
  );
});

test("offline is for each question, and nothing goes to another service", async () => {
  put({
    known: LODASH,
    files: { "yarn.lock": [npm("lodash", "4.17.15")] },
  });
  expect(await find({ offline: true })).toMatchObject({
    vulnerable: [
      {
        broughtBy: null,
        fix: { version: "4.18.0", left: 0, published: false },
      },
    ],
  });
  expect(calls()).toHaveLength(3);
  expect(calls().every((args) => args.includes('"--offline"'))).toBe(true);
  expect(asked).toEqual([]);
});

test("the answer says what nobody looked at, also if there is nothing else", async () => {
  write("api/osv-scanner.toml", "");
  write("package-lock.json", { lockfileVersion: 1, dependencies: {} });
  put({
    files: {
      "package-lock.json": [npm("left-pad", "1.3.0")],
      "api/requirements.txt": [
        { name: "pyyaml", version: "", ecosystem: "PyPI" },
      ],
      "pom.xml": [{ name: "a:b", version: "1", ecosystem: "Maven" }],
    },
    said: "Error running x extractor: web/pnpm-lock.yaml: could not extract\nAnother",
  });
  expect(await find()).toEqual({
    lockFiles: ["package-lock.json", "api/requirements.txt", "pom.xml"],
    packages: 3,
    vulnerable: [],
    found: 0,
    more: false,
    problems: [
      "Error running x extractor: web/pnpm-lock.yaml: could not extract",
      "Another",
      "Nobody looked at pyyaml, because it has no version in api/requirements.txt",
      "api/requirements.txt does not say what its packages need, so nobody looked at that",
      "pom.xml does not say what its packages need, so nobody looked at that",
      "The osv-scanner.toml beside api/requirements.txt says what to leave out. Suco shows all, so read it first",
    ],
  });
  expect(calls()).toHaveLength(1);
});

test("a lock file that Git ignores counts, and those of installed packages do not", async () => {
  const lodash = [npm("lodash", "4.17.15")];
  const installed = {
    "node_modules/a/yarn.lock": lodash,
    "node_modules/a/node_modules/b/yarn.lock": lodash,
    "api/.venv/lib/python3.13/site-packages/b/yarn.lock": lodash,
    "vendor/c/yarn.lock": lodash,
  };
  const problem =
    "Nobody looked at the lock files of installed packages in node_modules, api/.venv/lib/python3.13/site-packages, vendor";
  put({
    known: LODASH,
    files: { ...installed, "yarn.lock": lodash, "my-vendor/go.mod": [] },
    ignored: ["yarn.lock"],
  });
  expect(await find()).toMatchObject({
    lockFiles: ["yarn.lock", "my-vendor/go.mod"],
    found: 1,
    problems: [problem],
  });
  put({ files: installed });
  expect(await find()).toMatchObject(
    failure(`No lock file of the project has a package. ${problem}`),
  );
  // Somebody wants to know it about this one.
  write("vendor/c/package.json", {});
  put({ files: { "yarn.lock": lodash } });
  expect(await find({ folder: join(project, "vendor/c") })).toMatchObject({
    lockFiles: ["yarn.lock"],
    problems: [],
  });
});

test("it is an error if osv-scanner did not look", async () => {
  for (const [code, said] of [
    [128, "No package sources found"],
    [127, "Post https://api.osv.dev/v1/querybatch: connection refused"],
  ] as const) {
    put({ said, code });
    expect(await find()).toMatchObject(failure(said));
  }
  put({ code: 127 });
  expect(await find()).toMatchObject(failure("Its exit code is 127"));
  expect(await find({ folder: join(home, "nowhere") })).toMatchObject(
    failure("nowhere"),
  );
  expect(await find({}, { path: "/nowhere" })).toMatchObject(
    failure("Install osv-scanner 2"),
  );
  put({ said: "waits" });
  expect(await find({}, { speed: 200 })).toMatchObject(
    failure("No answer in 3 minutes"),
  );
});

test("more than 50 packages are cut, and the worst are there", async () => {
  const names = Array.from({ length: 51 }, (_, at) => `p${String(at)}`);
  put({
    known: names.map((name, at) => ({
      name,
      versions: ["1.0.0"],
      ids: [`GHSA-${name}`],
      score: at === 50 ? "9.0" : "8.9",
    })),
    files: { "yarn.lock": names.map((name) => npm(name, "1.0.0")) },
  });
  const output = await find();
  expect(output).toMatchObject({ found: 51, more: true });
  expect(output).toHaveProperty("vulnerable.length", 50);
  expect(output).toHaveProperty("vulnerable.0.name", "p50");
});

test.each([
  ["1.9.0", [["1.10.0", "1.11.0"]], "1.10.0"],
  // One version for all.
  ["3.2", [["3.2.4", "4.0.1"], ["4.2.9"], ["3.2.10"]], "4.2.9"],
  ["2.0.0-rc.1", [["2.0.0"]], "2.0.0"],
  ["2.0.0-beta.2", [["2.0.0-beta.10"]], "2.0.0-beta.10"],
  ["1!1.0", [["2.0", "1!1.2"]], "1!1.2"],
  ["2.0", [["1!1.0"]], "1!1.0"],
  [
    "0.0.0-20210226172049-e18ecbb05110",
    [
      [
        "0.0.0-20201216223049-8b5274cf687f",
        "0.0.0-20211209124913-491a49abca63",
      ],
    ],
    "0.0.0-20211209124913-491a49abca63",
  ],
  ["v0.17.0", [["0.9.0", "0.23.0"]], "0.23.0"],
  ["9.4.35.v20201120", [["9.4.41.v20210516"]], "9.4.41.v20210516"],
  ["2.9.10.7", [["2.9.10.8"]], "2.9.10.8"],
  // One of them has no fix.
  ["1.0.0", [["1.2.0"], []], "1.2.0"],
  ["5.0.0", [["4.0.0"]], null],
])("the version that fixes %s with %j is %s", async (version, fixes, fixed) => {
  put({
    known: fixes.map((some, at) => ({
      name: "x",
      // Without a fix, it is in each version.
      versions: some.length === 0 ? [version, "1.2.0"] : [version],
      ids: [`GHSA-${String(at)}`],
      fixed: some,
    })),
  });
  versions = {
    "/v3/systems/npm/packages/x": published("9.0.0-rc.1", ...fixes.flat()),
  };
  expect(await check({ name: "x", version })).toMatchObject({
    vulnerabilities: fixes.length,
    fix:
      fixed === null
        ? null
        : { version: fixed, left: fixes.filter((some) => !some[0]).length },
  });
});

test.each([
  // The names in Maven.
  ["2.0.30", ["2.0.29.Final", "2.0.31.Final", "2.0.30.Final"], "2.0.30.Final"],
  ["0.23.0", ["v0.22.0", "v0.23.1-0.20240101-abc", "v0.23.0"], "v0.23.0"],
  // Nobody published this one.
  ["1.2.3", ["1.2.2", "1.3.0-beta.1", "1.3.0", "1.2.4-rc.1"], "1.3.0"],
  ["1.2.3", ["1.2.2", "2.0.0-rc.2", "2.0.0-rc.1"], "2.0.0-rc.1"],
  ["1.2.3", ["1.2.2"], null],
])(
  "for the fix %s and the versions %j, it is %s",
  async (fixed, all, version) => {
    const ids = ["GHSA-1"];
    put({
      known: [{ name: "x", versions: ["1.0", "0.1"], ids, fixed: [fixed] }],
    });
    versions = { "/v3/systems/npm/packages/x": published(...all) };
    expect(await check({ name: "x", version: "0.1" })).toMatchObject({
      fix: version && { version, left: 0, published: true },
    });
  },
);

test("if deps.dev does not know the package, nobody looked if the version is there", async () => {
  put({
    known: LODASH,
    files: { "yarn.lock": [npm("lodash", "4.17.15")] },
  });
  expect(await find()).toMatchObject({
    vulnerable: [{ fix: { version: "4.18.0", left: 0, published: false } }],
  });
  expect(asked).toEqual(["/v3/systems/npm/packages/lodash"]);
});

test.each([
  ["9.0", undefined, "critical"],
  ["8.9", "LOW", "high"],
  ["4.0", undefined, "moderate"],
  ["0.1", undefined, "low"],
  ["", "MODERATE", "moderate"],
  ["", "negligible", "unknown"],
  ["", undefined, "unknown"],
])("CVSS %j and the word %s are %s", async (score, word, severity) => {
  const ids = ["GHSA-1"];
  const one = { name: "x", versions: ["1.0.0"], ids, score };
  put({ known: [word === undefined ? one : { ...one, word }] });
  versions = { "/v3/systems/npm/packages/x": [newest("1.0.0")] };
  expect(await check({ name: "x" })).toMatchObject({ worst: [{ severity }] });
});

test("a package has an answer before somebody adds it, for the newest version or for one", async () => {
  put({ known: LODASH });
  versions = {
    "/v3/systems/npm/packages/lodash": [
      newest("4.17.15", { isDefault: false }),
      newest("4.18.0"),
    ],
    "/v3/systems/cargo/packages/old": [
      newest("1.0.0", { isDeprecated: true, deprecatedReason: "Use new" }),
    ],
    "/v3/systems/npm/packages/%40nestjs%2Fcore": [newest("12.0.0")],
  };
  expect(await check({ name: "lodash" }, { suco: asProgram })).toEqual({
    version: "4.18.0",
    newest: {
      version: "4.18.0",
      publishedAt: "2026-04-01T21:01:20Z",
      deprecated: null,
    },
    malware: false,
    vulnerabilities: 0,
    worst: [],
    fix: null,
  });
  expect(await check({ name: "lodash", version: "4.17.15" })).toMatchObject({
    version: "4.17.15",
    newest: { version: "4.18.0" },
    vulnerabilities: 2,
    fix: { version: "4.18.0", left: 0, published: true },
  });
  expect(await check({ name: "old", ecosystem: "crates.io" })).toMatchObject({
    newest: { deprecated: "Use new" },
  });
  expect(await check({ name: "@nestjs/core" })).toMatchObject({
    version: "12.0.0",
  });
  put({ known: [{ name: "flask-x", versions: ["1"], ids: ["PYSEC-1"] }] });
  versions = { "/v3/systems/PyPI/packages/Flask-X": [newest("1")] };
  expect(await check({ name: "Flask-X", ecosystem: "PyPI" })).toMatchObject({
    vulnerabilities: 1,
  });
});

test("a name that is not public is an error, but Suco still knows old malware", async () => {
  expect(await check({ name: "made-up" })).toMatchObject({
    error: {
      _tag: "RequestFailed",
      status: 404,
      reason: expect.stringContaining("package not found"),
    },
  });
  expect(calls()).toEqual([]);
  put({ known: [{ name: "evil", versions: ["1.0.3"], ids: ["MAL-1"] }] });
  expect(await check({ name: "evil", version: "1.0.3" })).toMatchObject({
    newest: null,
    malware: true,
    fix: null,
  });
  expect(await check({ name: "x", ecosystem: "npmx" })).toMatchObject({
    _tag: "InvalidAbilityInput",
  });
});
