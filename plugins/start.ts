import { resolve } from "node:path";

/**
 * Start the MCP server from an installed plugin. Claude Code and Codex copy a
 * plugin without its dependencies, so this installs the locked versions first.
 * Stdout is for MCP messages only.
 */
const root = resolve(import.meta.dir, "..");
const code = await Bun.spawn(
  [process.execPath, "install", "--frozen-lockfile", "--production"],
  { cwd: root, stdout: "ignore", stderr: "inherit" },
).exited;
if (code !== 0) {
  process.exit(code);
}
// Codex starts this in the folder of the plugin. A relative path that an agent
// gives to an ability is in the user's project, which is in PWD.
// oxlint-disable-next-line node/no-process-env, effecttsgo/process-env -- this runs before the app and its Config
const project = process.env["PWD"];
if (process.cwd() === root && project) {
  process.chdir(project);
}
process.argv.push("mcp");
await import("../src/main.ts");
