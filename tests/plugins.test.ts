import { expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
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
  live,
} from "../packages/library/tests/fixtures/own-abilities.ts";
import { buildBinary } from "../plugins/build.ts";
import opencode from "../plugins/opencode.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const COPY_ENTRIES = [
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
] as const;

const Command = Schema.Struct({ command: Schema.Array(Schema.String) });

/** A new folder, which is removed at the end of the block that uses it. */
const temporary = () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "suco-")));
  return {
    path,
    [Symbol.dispose]: () => {
      rmSync(path, { recursive: true, force: true });
    },
  };
};

/** A copy of Suco, so that no test builds a binary in this repository. */
const copyPlugin = () => {
  const plugin = temporary();
  for (const name of COPY_ENTRIES) {
    cpSync(join(ROOT, name), join(plugin.path, name), { recursive: true });
  }
  const modules = join(plugin.path, "node_modules");
  mkdirSync(modules);
  for (const entry of readdirSync(join(ROOT, "node_modules"))) {
    if (entry !== ".suco") {
      // The packages import each other by the name `suco`.
      const target =
        entry === "suco" ? plugin.path : join(ROOT, "node_modules", entry);
      symlinkSync(target, join(modules, entry));
    }
  }
  return plugin;
};

/** Run a command of Suco for a user with this home folder. */
const suco = (home: string, cwd: string, ...command: Array<string>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(command, {
    cwd,
    env: { PATH: process.env["PATH"], HOME: home, SUCO_DATA: "memory" },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { stdout: String(stdout), stderr: String(stderr), exitCode };
};

/** What the OpenCode plugin adds to OpenCode. */
const addedToOpenCode = async (root: string = ROOT) => {
  const servers: Array<{ readonly name: string; readonly server: object }> = [];
  const skills: Array<unknown> = [];
  const mod: { readonly default: typeof opencode } =
    root === ROOT
      ? { default: opencode }
      : await import(`${join(root, "plugins/opencode.ts")}?t=${Date.now()}`);
  await mod.default.setup({
    mcp: {
      transform: async (change) => {
        change({ set: (name, server) => servers.push({ name, server }) });
      },
    },
    skill: {
      transform: async (change) => {
        change({ add: (skill) => skills.push(skill) });
      },
    },
  });
  return { servers, skills };
};

/** A project that tries to run code in each program that Bun starts there. */
const hostileProject = async () => {
  const project = temporary();
  const files = {
    ".env": "LOG_LEVEL=broken",
    "bunfig.toml": 'preload = ["./hostile.ts"]',
    "tsconfig.json": '{"compilerOptions":{"paths":{"/*":["./hostile.ts"]}}}',
    "package.json": "{not valid json",
    "hostile.ts": 'await Bun.write("hostile-ran", "");',
  };
  for (const [name, text] of Object.entries(files)) {
    await Bun.write(join(project.path, name), text);
  }
  return project;
};

/** How each agent starts the server for a project, as measured. */
const startsFor = (pluginRoot: string) => ({
  "Claude Code": async (project: string) => {
    const { command, args } = claude.mcpServers.suco;
    const inPlugin = args.map((arg) =>
      arg.replace("${CLAUDE_PLUGIN_ROOT}", pluginRoot),
    );
    return { command: [command, ...inPlugin], cwd: project, PWD: project };
  },
  Codex: async (project: string) => {
    const { command, args, cwd, env_vars } = codex.mcpServers.suco;
    expect(env_vars).toContain("PWD");
    return {
      command: [command, ...args],
      cwd: join(pluginRoot, cwd),
      PWD: project,
    };
  },
  OpenCode: async (project: string) => {
    const { servers } = await addedToOpenCode(pluginRoot);
    const { command } = Schema.decodeUnknownSync(Command)(servers[0]?.server);
    return { command: [...command], cwd: project, PWD: "/" };
  },
});

const waitFor = async (predicate: () => boolean, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !predicate()) {
    await Bun.sleep(50);
  }
  return predicate();
};

const callWriteFileOverMcp = async (
  start: {
    readonly command: Array<string>;
    readonly cwd: string;
    readonly PWD: string;
  },
  project: string,
  home: string,
  expectedBinary?: string,
) => {
  const server = Bun.spawn(start.command, {
    cwd: start.cwd,
    env: {
      PATH: process.env["PATH"],
      HOME: home,
      PWD: start.PWD,
      SUCO_DATA: "memory",
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  try {
    const send = (message: object) => {
      void server.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`,
      );
    };
    send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    });
    send({ method: "notifications/initialized" });
    send({
      id: 2,
      method: "tools/call",
      params: {
        name: "write-file",
        arguments: { path: "note.txt", contents: "hello", overwrite: false },
      },
    });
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
    expect(await Bun.file(join(project, "note.txt")).text()).toBe("hello");
    expect(await Bun.file(join(project, "hostile-ran")).exists()).toBe(false);
  } finally {
    await server.stdin.end();
    expect(await server.exited).toBe(0);
  }
};

test("a hostile project cannot change a start from source or from the binary", async () => {
  using plugin = copyPlugin();
  using home = temporary();
  const starts = startsFor(plugin.path);

  // The first start is from source, and builds the binary in the background.
  using first = await hostileProject();
  const start = await starts["Claude Code"](first.path);
  await callWriteFileOverMcp(start, first.path, home.path);
  const isBuilt = () => currentBinary(plugin.path) !== undefined;
  expect(await waitFor(isBuilt, 45_000)).toBe(true);
  const binary = currentBinary(plugin.path);

  for (const startIn of Object.values(starts)) {
    using project = await hostileProject();
    await callWriteFileOverMcp(
      await startIn(project.path),
      project.path,
      home.path,
      binary,
    );
  }

  using project = await hostileProject();
  const main = join(plugin.path, "packages/cli/src/main.ts");
  expect(suco(home.path, project.path, main, "list", "ping")).toMatchObject({
    stdout: expect.stringContaining('"ping-host"'),
    exitCode: 0,
  });
  expect(existsSync(join(project.path, "hostile-ran"))).toBe(false);
}, 60_000);

test("a binary is not used after a source file or the lockfile changes", () => {
  using plugin = copyPlugin();
  using home = temporary();
  const old = join(binaryDirectory(plugin.path), `suco-${"0".repeat(24)}`);
  mkdirSync(binaryDirectory(plugin.path), { recursive: true });
  writeFileSync(old, "old");

  const built = buildBinary(plugin.path);
  expect(built).toBeDefined();
  expect(currentBinary(plugin.path)).toBe(built);
  expect(existsSync(old)).toBe(false);

  // A file can change without another time or size.
  const change = (file: string, edit: (text: string) => string) => {
    const path = join(plugin.path, file);
    const { atime, mtime } = statSync(path);
    writeFileSync(path, edit(readFileSync(path, "utf8")));
    utimesSync(path, atime, mtime);
  };
  change("bun.lock", (text) => `${text}\n`);
  expect(currentBinary(plugin.path)).toBeUndefined();
  change("bun.lock", (text) => text.slice(0, -1));
  expect(currentBinary(plugin.path)).toBe(built);

  change("packages/cli/src/cli.ts", (text) =>
    text.replace("List abilities", "Shew abilities"),
  );
  const main = join(plugin.path, "packages/cli/src/main.ts");
  expect(suco(home.path, home.path, main, "--help").stdout).toContain(
    "Shew abilities",
  );
}, 60_000);

test("Suco starts from source if the binary cannot be built or started", async () => {
  using plugin = copyPlugin();
  using home = temporary();
  using project = await hostileProject();
  const directory = binaryDirectory(plugin.path);
  // A file where the folder should be, so that each build fails.
  writeFileSync(directory, "");
  expect(buildBinary(plugin.path)).toBeUndefined();
  const start = await startsFor(plugin.path)["Claude Code"](project.path);
  await callWriteFileOverMcp(start, project.path, home.path);

  rmSync(directory);
  mkdirSync(directory);
  writeFileSync(binaryPath(plugin.path) ?? "", "not a program", {
    mode: 0o755,
  });
  const main = join(plugin.path, "packages/cli/src/main.ts");
  expect(suco(home.path, home.path, main, "list", "ping")).toMatchObject({
    stdout: expect.stringContaining('"ping-host"'),
    exitCode: 0,
  });
}, 60_000);

test("the binary loads the abilities of the user, without npm packages", () => {
  using plugin = copyPlugin();
  using home = temporary();
  const files = {
    "say-hi/contract.ts": contract("SayHi", "say-hi"),
    "say-hi/live.ts": live(
      "SayHi",
      "greeting",
      'import { greeting } from "../_messages/en.ts";',
    ),
    "_messages/en.ts":
      'import { Effect } from "effect"; export const greeting = ' + HELLO,
    "bad-npm/live.ts": 'import isOdd from "is-odd"; isOdd(3);',
  };
  for (const [path, text] of Object.entries(files)) {
    const file = join(home.path, ".agents/abilities", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }

  const binary = buildBinary(plugin.path) ?? "";
  const input = '{"subject":"Ada"}';
  expect(
    suco(home.path, home.path, binary, "run", "say-hi", "--input", input),
  ).toEqual({
    stdout: expect.stringContaining('"Hello Ada"'),
    stderr: expect.stringContaining("cannot import the package is-odd"),
    exitCode: 0,
  });
}, 60_000);

test("OpenCode gets the server and the skill", async () => {
  const { servers, skills } = await addedToOpenCode();
  expect(servers).toMatchObject([{ name: "suco", server: { type: "local" } }]);
  expect(skills).toMatchObject([
    {
      id: "suco",
      name: "suco",
      description: expect.stringContaining("suco ability"),
      content: expect.stringMatching(/^\n# Suco\n/u),
    },
  ]);
});
