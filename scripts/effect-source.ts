/**
 * Clone Effect-TS/effect at the tag matching the installed `effect` package
 * into `.local/effect` as a read-only source reference for agents.
 * Provides migration guides, SCHEMA.md, CONFIG.md, platform/SQL packages, and
 * upstream tests that `node_modules/effect` omits. Never import `.local/effect`.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";

const root = join(import.meta.dir, "..");
const target = join(root, ".local", "effect");

const InstalledEffect = Schema.Struct({ version: Schema.String });

const { version } = Schema.decodeUnknownSync(InstalledEffect)(
  await Bun.file(join(root, "node_modules/effect/package.json")).json(),
);

const tag = `effect@${version}`;

function git(args: readonly string[], cwd = root): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "inherit",
  });

  if (result.exitCode !== 0) {
    throw new Error(`git ${args[0] ?? ""} failed`);
  }

  return result.stdout.toString().trim();
}

function refuse(reason: string): never {
  console.error(`.local/effect ${reason}. Remove it and rerun.`);
  process.exit(1);
}

if (existsSync(target)) {
  if (!existsSync(join(target, ".git"))) {
    refuse("is not a Git checkout");
  }

  if (!git(["tag", "--points-at", "HEAD"], target).split("\n").includes(tag)) {
    refuse(`is not at ${tag}`);
  }

  if (git(["status", "--porcelain", "--untracked-files=all"], target) !== "") {
    refuse("has local changes");
  }

  console.log(`.local/effect is already at ${tag}.`);
} else {
  git([
    "-c",
    "advice.detachedHead=false",
    "clone",
    "--quiet",
    "--depth",
    "1",
    "--branch",
    tag,
    "https://github.com/Effect-TS/effect",
    target,
  ]);

  console.log(`Cloned ${tag} into .local/effect.`);
}
