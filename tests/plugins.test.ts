import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import claude from "../.claude-plugin/plugin.json";
import codex from "../.codex-plugin/plugin.json";
import { version } from "../package.json";
import {
  binaryDirectory,
  binaryPath,
  currentBinary,
} from "../packages/cli/src/binary.ts";
import {
  contract,
  HELLO,
  implementation,
} from "../packages/library/tests/fixtures/own-abilities.ts";
import { buildBinary } from "../plugins/build.ts";
import opencode from "../plugins/opencode.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const COPY = [
  "packages",
  "providers",
  "plugins",
  "skills",
  ".claude-plugin",
  ".codex-plugin",
  "bun.lock",
  "package.json",
  "tsconfig.json",
  "bunfig.toml",
];
const Command = Schema.Struct({ command: Schema.Array(Schema.String) });

const tempDir = () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "suco-")));
  return {
    path,
    [Symbol.dispose]: () => {
      rmSync(path, { recursive: true, force: true });
    },
  };
};

const copyPlugin = () => {
  const plugin = tempDir();
  for (const name of COPY) {
    cpSync(join(ROOT, name), join(plugin.path, name), { recursive: true });
  }
  const modules = join(plugin.path, "node_modules");
  mkdirSync(modules);
  for (const entry of readdirSync(join(ROOT, "node_modules"))) {
    if (entry !== ".suco") {
      symlinkSync(join(ROOT, "node_modules", entry), join(modules, entry));
    }
  }
  return plugin;
};

const runCmd = (home: string, cwd: string, ...command: Array<string>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(command, {
    cwd,
    env: { PATH: process.env["PATH"], HOME: home, SUCO_DATA: "memory" },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { stdout: String(stdout), stderr: String(stderr), exitCode };
};

const hostileProject = () => {
  const project = tempDir();
  for (const [name, text] of Object.entries({
    ".env": "LOG_LEVEL=broken",
    "bunfig.toml": 'preload = ["./hostile.ts"]',
    "tsconfig.json": '{"compilerOptions":{"paths":{"/*":["./hostile.ts"]}}}',
    "package.json": "{not valid json",
    "hostile.ts": 'await Bun.write("hostile-ran", "");',
  })) {
    writeFileSync(join(project.path, name), text);
  }
  return project;
};

const openCodeSetup = async (root: string) => {
  const servers: Array<{ readonly name: string; readonly server: object }> = [];
  const skills: Array<unknown> = [];
  const mod: { readonly default: typeof opencode } = await import(
    `${join(root, "plugins/opencode.ts")}?t=${Date.now()}`
  );
  await mod.default.setup({
    mcp: {
      transform: async (fn) => {
        fn({ set: (name, server) => servers.push({ name, server }) });
      },
    },
    skill: {
      transform: async (fn) => {
        fn({ add: (skill) => skills.push(skill) });
      },
    },
  });
  return { servers, skills };
};

const callMcpWrite = async (
  command: ReadonlyArray<string>,
  cwd: string,
  PWD: string,
  project: string,
  home: string,
  expectedBinary?: string,
) => {
  const server = Bun.spawn([...command], {
    cwd,
    env: { PATH: process.env["PATH"], HOME: home, PWD, SUCO_DATA: "memory" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  try {
    const msgs = [
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      },
      { method: "notifications/initialized" },
      {
        id: 2,
        method: "tools/call",
        params: {
          name: "write-file",
          arguments: { path: "note.txt", contents: "hello" },
        },
      },
    ];
    for (const m of msgs) {
      void server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
    }
    const decoder = new TextDecoder();
    let output = "";
    for await (const chunk of server.stdout) {
      output += decoder.decode(chunk, { stream: true });
      if (output.includes('"id":2')) {
        break;
      }
    }
    expect(output).toContain(`{"name":"suco","version":"${version}"}`);
    if (expectedBinary !== undefined && process.platform === "linux") {
      const cmdline = readFileSync(`/proc/${server.pid}/cmdline`, "utf8").split(
        "\0",
      )[0];
      expect(cmdline).toBe(expectedBinary);
    }
    expect(readFileSync(join(project, "note.txt"), "utf8")).toBe("hello");
    expect(existsSync(join(project, "hostile-ran"))).toBe(false);
  } finally {
    await server.stdin.end();
    expect(await server.exited).toBe(0);
  }
};

const claudeCmd = (root: string) => [
  claude.mcpServers.suco.command,
  ...claude.mcpServers.suco.args.map((a) =>
    a.replace("${CLAUDE_PLUGIN_ROOT}", root),
  ),
];

let sharedPlugin: ReturnType<typeof copyPlugin>;
let sharedBinary = "";
let staleRemoved = false;

beforeAll(async () => {
  sharedPlugin = copyPlugin();
  using home = tempDir();
  using first = hostileProject();
  const stale = join(
    binaryDirectory(sharedPlugin.path),
    `suco-${"0".repeat(24)}`,
  );
  mkdirSync(binaryDirectory(sharedPlugin.path), { recursive: true });
  writeFileSync(stale, "old");

  // First start runs from source, ignores hostile project, and compiles binary in background.
  await callMcpWrite(
    claudeCmd(sharedPlugin.path),
    first.path,
    first.path,
    first.path,
    home.path,
  );
  const deadline = Date.now() + 45_000;
  while (
    Date.now() < deadline &&
    currentBinary(sharedPlugin.path) === undefined
  ) {
    await Bun.sleep(50);
  }
  sharedBinary = currentBinary(sharedPlugin.path) ?? "";
  expect(sharedBinary).not.toBe("");
  staleRemoved = !existsSync(stale);
}, 60_000);

afterAll(() => {
  sharedPlugin?.[Symbol.dispose]();
});

test("compiled binary isolates hostile projects for all agents and loads user abilities", async () => {
  using home = tempDir();
  expect(staleRemoved).toBe(true);

  const oc = await openCodeSetup(sharedPlugin.path);
  expect(oc.servers).toMatchObject([
    { name: "suco", server: { type: "local" } },
  ]);
  expect(oc.skills).toMatchObject([
    {
      id: "suco",
      name: "suco",
      description: expect.stringContaining("suco ability"),
      content: expect.stringMatching(/^\n# Suco\n/u),
    },
  ]);
  // Codex passes no other variable. Without the last two, Suco does not find what is trusted.
  for (const name of ["PWD", "XDG_CONFIG_HOME", "XDG_STATE_HOME"]) {
    expect(codex.mcpServers.suco.env_vars).toContain(name);
  }
  const ocCmd = [
    ...Schema.decodeUnknownSync(Command)(oc.servers[0]?.server).command,
  ];

  const starts = [
    (p: string) => [claudeCmd(sharedPlugin.path), p, p] as const,
    (p: string) =>
      [
        [codex.mcpServers.suco.command, ...codex.mcpServers.suco.args],
        join(sharedPlugin.path, codex.mcpServers.suco.cwd),
        p,
      ] as const,
    () => [ocCmd, "", "/"] as const,
  ];
  for (const make of starts) {
    using project = hostileProject();
    const [cmd, cwd, pwd] = make(project.path);
    await callMcpWrite(
      cmd,
      cwd || project.path,
      pwd,
      project.path,
      home.path,
      sharedBinary,
    );
  }

  using project = hostileProject();
  const main = join(sharedPlugin.path, "packages/cli/src/main.ts");
  expect(
    runCmd(
      home.path,
      project.path,
      sharedBinary,
      "code",
      'return search("ping-host")[0].name',
    ),
  ).toMatchObject({
    stdout: expect.stringContaining('"ping-host"'),
    exitCode: 0,
  });
  expect(runCmd(home.path, project.path, main, "list", "ping")).toMatchObject({
    stdout: expect.stringContaining('"ping-host"'),
    exitCode: 0,
  });
  expect(existsSync(join(project.path, "hostile-ran"))).toBe(false);

  const files = {
    "say-hi/contract.ts": contract("SayHi", "say-hi"),
    "say-hi/run.ts": implementation(
      "SayHi",
      "greeting",
      'import { greeting } from "../_messages/en.ts";',
    ),
    "_messages/en.ts":
      'import { Effect } from "effect"; export const greeting = ' + HELLO,
    "bad-npm/run.ts": 'import isOdd from "is-odd"; isOdd(3);',
  };
  for (const [path, text] of Object.entries(files)) {
    const file = join(home.path, ".agents/abilities", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  expect(
    runCmd(
      home.path,
      home.path,
      sharedBinary,
      "run",
      "say-hi",
      "--input",
      '{"subject":"Ada"}',
    ),
  ).toEqual({
    stdout: expect.stringContaining('"Hello Ada"'),
    stderr: expect.stringContaining("cannot import the package is-odd"),
    exitCode: 0,
  });
}, 60_000);

test("a binary takes first-party abilities only from its own sources", () => {
  using home = tempDir();
  using other = tempDir();
  const set = "abilities/git";
  for (const folder of [sharedPlugin.path, other.path]) {
    cpSync(join(ROOT, set), join(folder, set), { recursive: true });
  }
  // Nobody reaches GitHub in this test.
  writeFileSync(
    join(home.path, ".gitconfig"),
    `[url "${home.path}/nothing/"]\n  insteadOf = https://github.com/\n`,
  );
  const add = (binary: string) =>
    runCmd(home.path, home.path, binary, "add", "git");
  expect(add(sharedBinary)).toMatchObject({
    stdout: expect.stringContaining('"read-git-repositories"'),
    exitCode: 0,
  });
  const copy = join(other.path, "node_modules/.suco/suco");
  mkdirSync(dirname(copy), { recursive: true });
  linkSync(sharedBinary, copy);
  expect(add(copy)).toMatchObject({
    stderr: expect.stringContaining("AbilitiesNotAdded"),
    exitCode: 1,
  });
}, 60_000);

test("binary hash invalidates on lockfile or source change and falls back to source on error", async () => {
  using home = tempDir();
  const edit = (file: string, fn: (text: string) => string) => {
    const path = join(sharedPlugin.path, file);
    const { atime, mtime } = statSync(path);
    writeFileSync(path, fn(readFileSync(path, "utf8")));
    utimesSync(path, atime, mtime);
  };
  edit("bun.lock", (t) => `${t}\n`);
  expect(currentBinary(sharedPlugin.path)).toBeUndefined();
  edit("bun.lock", (t) => t.slice(0, -1));
  expect(currentBinary(sharedPlugin.path)).toBe(sharedBinary);

  edit("packages/cli/src/cli.ts", (t) =>
    t.replace("List abilities", "Shew abilities"),
  );
  expect(
    runCmd(
      home.path,
      home.path,
      join(sharedPlugin.path, "packages/cli/src/main.ts"),
      "--help",
    ).stdout,
  ).toContain("Shew abilities");

  // Unbuildable or broken binary falls back to source cleanly.
  using plugin = copyPlugin();
  using project = hostileProject();
  const dir = binaryDirectory(plugin.path);
  writeFileSync(dir, "");
  expect(buildBinary(plugin.path)).toBeUndefined();
  await callMcpWrite(
    claudeCmd(plugin.path),
    project.path,
    project.path,
    project.path,
    home.path,
  );

  rmSync(dir);
  mkdirSync(dir);
  writeFileSync(binaryPath(plugin.path) ?? "", "not a program", {
    mode: 0o755,
  });
  expect(
    runCmd(
      home.path,
      home.path,
      join(plugin.path, "packages/cli/src/main.ts"),
      "list",
      "ping",
    ),
  ).toMatchObject({
    stdout: expect.stringContaining('"ping-host"'),
    exitCode: 0,
  });
}, 60_000);
