import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const OPTIONAL = "@alchemy.run/ai";
const program = realpathSync(mkdtempSync(join(tmpdir(), "suco-npm-")));
const suco = join(program, "node_modules/@aiconsultancy/suco");
afterAll(() => {
  rmSync(program, { recursive: true, force: true });
});

const runIn = (cwd: string, ...command: Array<string>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(command, {
    cwd,
    // As on a build server: several people work on `build-package`.
    env: {
      PATH: process.env["PATH"],
      HOME: program,
      SUCO_DATA: "memory",
      CI: "true",
    },
  });
  return { stdout: String(stdout), stderr: String(stderr), exitCode };
};
const run = (...command: Array<string>) => runIn(program, ...command);
const install = (name: string) => {
  const link = join(program, "node_modules", name);
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join(ROOT, "node_modules", name), link);
};
const manifest = () => Bun.file(join(suco, "package.json")).json();

beforeAll(async () => {
  for (const command of ["trust", "run"]) {
    const main = join(ROOT, "packages/cli/src/main.ts");
    const { stderr, exitCode } = runIn(
      ROOT,
      process.execPath,
      main,
      command,
      "build-package",
    );
    if (exitCode !== 0) {
      throw new Error(stderr);
    }
  }
  const built = join(ROOT, "dist/npm");
  cpSync(built, suco, { recursive: true });
  rmSync(built, { recursive: true });
  const { dependencies, peerDependencies } = await manifest();
  Object.keys({ ...dependencies, ...peerDependencies })
    .filter((name) => name !== OPTIONAL)
    .forEach(install);
  await Bun.write(join(program, "package.json"), '{"type":"module"}');
}, 60_000);

const namesWith = async (kind: "types" | "default") =>
  Object.entries<object>((await manifest()).exports)
    .filter(([, entry]) => Object.hasOwn(entry, kind))
    .map(([key]) => key.replace(".", "@aiconsultancy/suco"));

test("npm package ships clean files, no Subspace, working CLI/version, and plugin start", async () => {
  expect(readdirSync(suco).toSorted()).toEqual([
    "LICENSE",
    "README.md",
    "abilities",
    "bunfig.toml",
    "examples",
    "lib",
    "package.json",
    "packages",
    "plugins",
    "providers",
    "skills",
    "tsconfig.json",
  ]);
  expect(
    readdirSync(suco, { recursive: true, encoding: "utf8" }).filter((path) =>
      /\.test\.|(?:^|[\\/])(?:tests|node_modules|\.env.*)(?:$|[\\/])/u.test(
        path,
      ),
    ),
  ).toEqual([]);

  const pkg = await manifest();
  expect(pkg.name).toBe("@aiconsultancy/suco");
  expect(Object.hasOwn(pkg.exports, "./subspace")).toBe(false);
  expect(readdirSync(join(suco, "providers"))).not.toContain("subspace");

  const main = join(suco, "packages/cli/src/main.ts");
  expect(
    run(process.execPath, main, "code", 'return search("ping-host")[0].name'),
  ).toMatchObject({
    stdout: expect.stringContaining('"ping-host"'),
    exitCode: 0,
  });
  expect(run(process.execPath, main, "list", "subspace")).toMatchObject({
    exitCode: 0,
    stdout: "[]\n",
  });
  const listed = run(process.execPath, main, "list", "ping-host");
  expect(listed.stderr).toBe("");
  expect(JSON.parse(listed.stdout)).toMatchObject([{ name: "ping-host" }]);
  expect(run(process.execPath, main, "--version")).toEqual({
    stdout: `suco v${pkg.version}\n`,
    stderr: "",
    exitCode: 0,
  });
  expect(run(process.execPath, join(suco, "plugins/start.ts"))).toEqual({
    stdout: "",
    stderr: "",
    exitCode: 0,
  });
});

test("the packaged CLI can load an ability it creates", () => {
  const main = join(suco, "packages/cli/src/main.ts");
  const name = "echo-demo";
  const input = JSON.stringify({
    repository: program,
    name,
    description: "Echo a subject.",
  });
  expect(
    run(process.execPath, main, "run", "create-ability", "--input", input)
      .exitCode,
  ).toBe(0);
  expect(run(process.execPath, main, "trust", name).exitCode).toBe(0);
  expect(run(process.execPath, main, "show", name)).toMatchObject({
    exitCode: 0,
    stdout: expect.stringContaining(name),
  });
});

test("the packaged CLI can add a first-party workflow to a project", () => {
  const main = join(suco, "packages/cli/src/main.ts");
  const project = join(program, "site");
  mkdirSync(project);
  const cli = (...args: Array<string>) =>
    runIn(project, process.execPath, main, ...args);
  const added = cli("add", "network", "--project");
  expect(added.exitCode).toBe(0);
  expect(JSON.parse(added.stdout)).toMatchObject({
    abilities: expect.arrayContaining(["check-website", "wait-for-website"]),
  });
  expect(cli("trust", "wait-for-website", "check-website")).toMatchObject({
    exitCode: 0,
    stderr: "",
  });
  expect(cli("list", "wait-for-website")).toMatchObject({
    exitCode: 0,
    stdout: expect.stringContaining('"wait-for-website"'),
  });
  expect(cli("show", "wait-for-website")).toMatchObject({
    exitCode: 0,
    stdout: expect.stringContaining('"check-website"'),
  });
});

const node = Bun.which("node") ?? "node";
const withNode = test.skipIf(
  Bun.which("node") === null && process.env["CI"] === undefined,
);
const importInNode = (names: ReadonlyArray<string>) =>
  run(
    node,
    "--input-type=module",
    "--eval",
    `${names.map((n) => `await import("${n}");`).join("\n")}\nconsole.log(typeof Bun);`,
  );
const IMPORTED = { stdout: "undefined\n", stderr: "", exitCode: 0 };

withNode("Node can import the compiled files", async () => {
  const names = await namesWith("default");
  expect(names).toContain("@aiconsultancy/suco/history");
  expect(names).not.toContain("@aiconsultancy/suco/local");
  expect(
    importInNode(names.filter((n) => n !== "@aiconsultancy/suco/alchemy")),
  ).toEqual(IMPORTED);
});

const LIBRARY = `
import { Effect, Schema } from "effect";
import { Ability, Provider } from "@aiconsultancy/suco";
import { PingHost, PingHostImplementation } from "@aiconsultancy/suco/hosts";
export class CheckHome extends Ability("check-home", {
  description: "Check if the computer at home answers.",
  effect: "reads",
  input: { host: Schema.String },
  output: { up: Schema.Boolean },
  uses: [PingHost],
}) {}
export const CheckHomeImplementation = CheckHome.implement(
  Effect.gen(function* () {
    const ping = yield* PingHost;
    return ({ host }) =>
      ping({ host }).pipe(Effect.orDie, Effect.map(({ reachable }) => ({ up: reachable })));
  }),
);
export const provider = Provider("home", { abilities: [CheckHomeImplementation, PingHostImplementation] });
export const wrong: number = PingHost.contract.name;
`;

describe("with the optional package of Alchemy", () => {
  beforeAll(() => {
    install(OPTIONAL);
  });

  withNode("Node can import `@aiconsultancy/suco/alchemy`", () => {
    expect(importInNode(["@aiconsultancy/suco/alchemy"])).toEqual(IMPORTED);
  });

  test.each([
    { module: "NodeNext" },
    { module: "ESNext", moduleResolution: "Bundler" },
    {
      module: "ESNext",
      moduleResolution: "Bundler",
      customConditions: ["bun"],
    },
  ])("a library can use the types with %o", async (modules) => {
    const names = await namesWith("types");
    await Bun.write(
      join(program, "all.ts"),
      names.map((n, i) => `export * as n${i} from "${n}";`).join("\n"),
    );
    await Bun.write(join(program, "library.ts"), LIBRARY);
    await Bun.write(
      join(program, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          ...modules,
          target: "ES2024",
          strict: true,
          declaration: true,
          outDir: "out",
          rootDir: ".",
          types: [],
        },
        files: ["all.ts", "library.ts"],
      }),
    );
    const { stdout } = run(
      process.execPath,
      join(ROOT, "node_modules/typescript/bin/tsc"),
      "--pretty",
      "false",
    );
    const problems = stdout
      .split("\n")
      .filter((line) =>
        /^(?:all|library|node_modules\/@aiconsultancy\/suco)\b/u.test(line),
      );
    expect(problems).toEqual([
      expect.stringMatching(/^library\.ts.*'string' is not assignable/u),
    ]);
  });
});
