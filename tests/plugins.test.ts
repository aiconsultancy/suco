import { expect, test } from "bun:test";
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
