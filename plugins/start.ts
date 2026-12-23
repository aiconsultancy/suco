import { fileURLToPath } from "node:url";

/**
 * Start the MCP server from an installed plugin. Claude Code and Codex copy a
 * plugin without its dependencies, so this installs the locked versions first.
 * Stdout is for MCP messages only.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const code = await Bun.spawn(
  [process.execPath, "install", "--frozen-lockfile", "--production"],
  { cwd: root, stdout: "ignore", stderr: "inherit" },
).exited;
if (code !== 0) {
  process.exit(code);
}
process.argv.push("mcp");
await import("../src/main.ts");
