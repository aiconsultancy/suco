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
/** Suco does not install this. Only `suco/alchemy` needs it. */
const OPTIONAL = "@alchemy.run/ai";

/** A program of somebody else, in another folder, with Suco from npm. */
const program = realpathSync(mkdtempSync(join(tmpdir(), "suco-npm-")));
const suco = join(program, "node_modules/suco");
afterAll(() => {
  rmSync(program, { recursive: true, force: true });
});

const runIn = (cwd: string, ...command: Array<string>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(command, {
    cwd,
    env: { PATH: process.env["PATH"], HOME: program, SUCO_DATA: "memory" },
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
  // Only what the package declares, so that a missing dependency is found.
  const { dependencies, peerDependencies } = await manifest();
  Object.keys({ ...dependencies, ...peerDependencies })
    .filter((name) => name !== OPTIONAL)
    .forEach(install);
  await Bun.write(join(program, "package.json"), '{"type":"module"}');
}, 60_000);

/** All names to import from Suco that have an entry of this kind. */
const namesWith = async (kind: "types" | "default") => {
  const entries: Readonly<Record<string, object>> = (await manifest()).exports;
  return Object.entries(entries)
    .filter(([, entry]) => Object.hasOwn(entry, kind))
    .map(([key]) => key.replace(".", "suco"));
};

test("the npm package has only what a user needs", () => {
  expect(readdirSync(suco).toSorted()).toEqual([
    "LICENSE",
    "README.md",
    "bunfig.toml",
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
});

test("a fresh npm install has no Subspace provider or tools", async () => {
  expect(Object.hasOwn((await manifest()).exports, "./subspace")).toBe(false);
  expect(readdirSync(join(suco, "providers"))).not.toContain("subspace");
  const main = join(suco, "packages/cli/src/main.ts");
  const result = run(process.execPath, main, "list", "subspace");
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([]);
});

test("the command of the npm package works", () => {
  const { stdout, stderr } = run(
    process.execPath,
    join(suco, "packages/cli/src/main.ts"),
    "list",
    "ping-host",
  );
  expect(stderr).toBe("");
  expect(JSON.parse(stdout)).toMatchObject([{ name: "ping-host" }]);
});

test("the command says the version of the npm package", async () => {
  const { version } = await manifest();
  const main = join(suco, "packages/cli/src/main.ts");
  expect(run(process.execPath, main, "--version")).toEqual({
    stdout: `suco v${version}\n`,
    stderr: "",
    exitCode: 0,
  });
});

test("the plugin in the npm package starts the server", () => {
  expect(run(process.execPath, join(suco, "plugins/start.ts"))).toEqual({
    stdout: "",
    stderr: "",
    exitCode: 0,
  });
});

const node = Bun.which("node") ?? "node";
const withNode = test.skipIf(
  Bun.which("node") === null && process.env["CI"] === undefined,
);
const importInNode = (names: ReadonlyArray<string>) => {
  const imports = names.map((name) => `await import("${name}");`).join("\n");
  const code = `${imports}\nconsole.log(typeof Bun);`;
  return run(node, "--input-type=module", "--eval", code);
};
const IMPORTED = { stdout: "undefined\n", stderr: "", exitCode: 0 };

withNode("Node can import the compiled files", async () => {
  const names = await namesWith("default");
  expect(names).toContain("suco/linear");
  expect(names).not.toContain("suco/local");
  expect(importInNode(names.filter((name) => name !== "suco/alchemy"))).toEqual(
    IMPORTED,
  );
});

const LIBRARY = `
import { Effect, Schema } from "effect";
import { Ability, Provider } from "suco";
import { PingHost, PingHostLive } from "suco/hosts";
export class CheckHome extends Ability("check-home", {
  description: "Check if the computer at home answers.",
  effect: "reads",
  input: { host: Schema.String },
  output: { up: Schema.Boolean },
  uses: [PingHost],
}) {}
export const CheckHomeLive = CheckHome.live(
  Effect.gen(function* () {
    const ping = yield* PingHost;
    return ({ host }) =>
      ping({ host }).pipe(
        Effect.orDie,
        Effect.map(({ reachable }) => ({ up: reachable })),
      );
  }),
);
export const provider = Provider("home", {
  abilities: [CheckHomeLive, PingHostLive],
});
export const wrong: number = PingHost.contract.name;
`;

describe("with the optional package of Alchemy", () => {
  beforeAll(() => {
    install(OPTIONAL);
  });

  withNode("Node can import `suco/alchemy`", () => {
    expect(importInNode(["suco/alchemy"])).toEqual(IMPORTED);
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
    const all = names.map((name, i) => `export * as n${i} from "${name}";`);
    await Bun.write(join(program, "all.ts"), all.join("\n"));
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
    // Without `skipLibCheck`, so that a mistake in the types of Suco is found too.
    const problems = stdout
      .split("\n")
      .filter((line) => /^(?:all|library|node_modules\/suco)\b/u.test(line));
    expect(problems).toEqual([
      expect.stringMatching(/^library\.ts.*'string' is not assignable/u),
    ]);
  });
});
