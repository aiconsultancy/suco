import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import claude from "../.claude-plugin/plugin.json";
import codex from "../.codex-plugin/plugin.json";
import opencode from "../plugins/opencode.ts";

const file = (path: string) =>
  Bun.file(new URL(`../${path}`, import.meta.url)).exists();

test("Claude Code and Codex start the same server", async () => {
  const [fromClaude] = claude.mcpServers.suco.args;
  const [fromCodex] = codex.mcpServers.suco.args;
  expect(fromClaude).toBe(`\${CLAUDE_PLUGIN_ROOT}/${fromCodex}`);
  expect(await file(fromCodex ?? "")).toBe(true);
});

test("a relative path is in the user's project, not in the plugin", async () => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "suco-project-")));
  const { args, cwd, env_vars } = codex.mcpServers.suco;
  expect(env_vars).toContain("PWD");
  // What Codex does: it starts in the plugin, with only the listed variables.
  const server = Bun.spawn(["bun", ...args], {
    cwd: fileURLToPath(new URL(`../${cwd}`, import.meta.url)),
    env: { PATH: process.env["PATH"], PWD: project, SUCO_DATA: "memory" },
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
  } finally {
    server.kill();
    await server.exited;
    rmSync(project, { recursive: true });
  }
}, 30_000);

test("OpenCode gets the server and the skill", async () => {
  const added: Array<unknown> = [];
  await opencode.setup({
    mcp: {
      transform: async (change) => {
        change({ set: (name, server) => added.push({ name, ...server }) });
      },
    },
    skill: {
      transform: async (change) => {
        change({ add: (skill) => added.push(skill) });
      },
    },
  });
  expect(added).toMatchObject([
    {
      name: "suco",
      type: "local",
      command: ["bun", expect.stringMatching(/src\/main\.ts$/u), "mcp"],
    },
    {
      id: "suco",
      name: "suco",
      description: expect.stringContaining("suco ability"),
      content: expect.stringMatching(/^\n# Suco\n/u),
    },
  ]);
});
