import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import claude from "../.claude-plugin/plugin.json";
import codex from "../.codex-plugin/plugin.json";
import opencode from "../plugins/opencode.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** What the OpenCode plugin adds to OpenCode. */
const addedToOpenCode = async () => {
  const servers: Array<{ readonly name: string; readonly server: object }> = [];
  const skills: Array<unknown> = [];
  await opencode.setup({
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
  const project = realpathSync(mkdtempSync(join(tmpdir(), "suco-project-")));
  const files = {
    ".env": "LOG_LEVEL=broken",
    "bunfig.toml": 'preload = ["./hostile.ts"]',
    "tsconfig.json": '{"compilerOptions":{"paths":{"/*":["./hostile.ts"]}}}',
    "hostile.ts": 'await Bun.write("hostile-ran", "");',
  };
  for (const [name, text] of Object.entries(files)) {
    await Bun.write(join(project, name), text);
  }
  return project;
};

const Command = Schema.Struct({ command: Schema.Array(Schema.String) });

/** How each agent starts the server for a project, as measured. */
const starts = {
  "Claude Code": async (project: string) => {
    const { command, args } = claude.mcpServers.suco;
    const inPlugin = args.map((arg) =>
      arg.replace("${CLAUDE_PLUGIN_ROOT}", ROOT),
    );
    return { command: [command, ...inPlugin], cwd: project, PWD: project };
  },
  Codex: async (project: string) => {
    const { command, args, cwd, env_vars } = codex.mcpServers.suco;
    expect(env_vars).toContain("PWD");
    return { command: [command, ...args], cwd: join(ROOT, cwd), PWD: project };
  },
  OpenCode: async (project: string) => {
    const { servers } = await addedToOpenCode();
    const { command } = Schema.decodeUnknownSync(Command)(servers[0]?.server);
    return { command: [...command], cwd: project, PWD: "/" };
  },
};

test.each(Object.entries(starts))(
  "%s starts Suco in the project, without the settings of the project",
  async (_, startIn) => {
    const project = await hostileProject();
    const { command, cwd, PWD } = await startIn(project);
    const server = Bun.spawn(command, {
      cwd,
      env: { PATH: process.env["PATH"], PWD, SUCO_DATA: "memory" },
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
      expect(await Bun.file(join(project, "note.txt")).text()).toBe("hello");
      expect(await Bun.file(join(project, "hostile-ran")).exists()).toBe(false);
    } finally {
      server.kill();
      await server.exited;
      rmSync(project, { recursive: true });
    }
  },
  30_000,
);

test("the suco command does not use the settings of the project", async () => {
  const project = await hostileProject();
  const { stdout } = Bun.spawnSync(
    [join(ROOT, "src/main.ts"), "list", "ping"],
    {
      cwd: project,
      env: { PATH: process.env["PATH"], SUCO_DATA: "memory" },
    },
  );
  expect(String(stdout)).toContain('"ping-host"');
  expect(await Bun.file(join(project, "hostile-ran")).exists()).toBe(false);
  rmSync(project, { recursive: true });
});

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
