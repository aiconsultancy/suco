/**
 * Compile Suco for this computer, as a release has it: `dist/suco-linux-x64.tar.gz`. It
 * needs no Bun. mise finds the right file by the system and the processor in its name.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { compile } from "../plugins/build.ts";

const ROOT = resolve(import.meta.dir, "..");
const name = `suco-${process.platform}-${process.arch}`;
const folder = join(ROOT, "dist", name);
const archive = `${folder}.tar.gz`;

rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
if (!compile(ROOT, join(folder, "suco"))) {
  throw new Error("Bun cannot compile Suco");
}
const files = ["-C", folder, "suco", "-C", ROOT, "LICENSE"];
const { exitCode, stderr } = Bun.spawnSync(["tar", "-czf", archive, ...files]);
if (exitCode !== 0) {
  throw new Error(`tar failed\n${String(stderr)}`);
}
console.log(archive);
