import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { currentBinary, execBinary } from "../packages/cli/src/binary.ts";
import { startBackgroundBuild } from "./build.ts";

/**
 * Start the MCP server from an installed plugin. Claude Code and Codex copy a
 * plugin without its dependencies, so this installs the locked versions first.
 * Stdout is for MCP messages only.
 */
const root = resolve(import.meta.dir, "..");

// Codex starts this in the folder of the plugin. A relative path that an agent
// gives to an ability is in the user's project, which is in PWD.
// oxlint-disable-next-line node/no-process-env, effecttsgo/process-env -- this runs before the app and its Config
const project = process.env["PWD"];
if (process.cwd() === root && project) {
  process.chdir(project);
}

const binary = currentBinary(root);
if (binary !== undefined) {
  await execBinary(binary, ["mcp"]);
}

if (existsSync(join(root, "bun.lock"))) {
  const code = await Bun.spawn(
    [process.execPath, "install", "--frozen-lockfile", "--production"],
    { cwd: root, stdout: "ignore", stderr: "inherit" },
  ).exited;
  if (code !== 0) {
    process.exit(code);
  }
  // Without the lockfile, as in the npm package, there can be no binary.
  startBackgroundBuild(root);
}

process.argv.push("mcp");
await import("../packages/cli/src/main.ts");
