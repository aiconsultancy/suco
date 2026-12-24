/**
 * Make the npm package: the sources for Bun, and compiled files with types for all others.
 * This does not publish it. The `package.json` of the repository stays as it is, because
 * `bun add github:aiconsultancy/suco` installs the sources without this step.
 */
import { cpSync, readdirSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import manifest from "../package.json";

const ROOT = resolve(import.meta.dir, "..");
const CONTENTS = [
  "packages/*/src/**",
  "providers/*/index.ts",
  "providers/*/{src,client}/**",
  "plugins/*.ts",
  "skills/**",
  "bunfig.toml",
  "tsconfig.json",
  "LICENSE",
  "README.md",
].map((pattern) => new Bun.Glob(pattern));

const run = (...command: ReadonlyArray<string>): string => {
  const { exitCode, stdout } = Bun.spawnSync([...command], {
    cwd: ROOT,
    stderr: "inherit",
  });
  if (exitCode !== 0) {
    throw new Error(`${command.join(" ")} failed\n${String(stdout)}`);
  }
  return String(stdout);
};

/** These use the loader and the SQLite of Bun, so there is no other way to run them. */
const ONLY_BUN = ["./library", "./local"];

const entryOf = (name: string, source: string) => {
  const path = source.replace("./", "./lib/").replace(/\.ts$/u, "");
  const entry = { types: `${path}.d.ts`, bun: source };
  return ONLY_BUN.includes(name) ? entry : { ...entry, default: `${path}.js` };
};

const packageJson = () => {
  const { name, version, description, license, homepage, repository } =
    manifest;
  const { effect, ...dependencies } = manifest.dependencies;
  const {
    "./server": server,
    "./package.json": self,
    ...sources
  } = manifest.exports;
  const entries = Object.entries(sources).map(([key, source]) => [
    key,
    entryOf(key, source),
  ]);
  return {
    name,
    version,
    description,
    license,
    homepage,
    repository,
    type: manifest.type,
    bin: manifest.bin,
    exports: {
      ...Object.fromEntries(entries),
      "./server": server,
      "./package.json": self,
    },
    dependencies,
    // A program and Suco must use the same copy of Effect.
    peerDependencies: { ...manifest.peerDependencies, effect: `~${effect}` },
    peerDependenciesMeta: manifest.peerDependenciesMeta,
  };
};

/** Write the package in `target`, which must be a new or empty folder. */
export const buildPackage = async (target: string): Promise<void> => {
  // Only files that are in Git, so that no private or unfinished file gets out.
  const files = run("git", "ls-files", "-z")
    .split("\0")
    .filter((file) => CONTENTS.some((pattern) => pattern.match(file)));
  for (const file of files) {
    cpSync(join(ROOT, file), join(target, file));
  }
  const lib = join(target, "lib");
  run(
    "bun",
    "x",
    "--bun",
    "--no-install",
    "effect-tsgo",
    "tsc",
    "--project",
    "tsconfig.build.json",
    "--outDir",
    lib,
  );
  // TypeScript also compiles files that are not in Git.
  const inGit = new Set(files);
  for (const entry of readdirSync(lib, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    const source = relative(lib, path).replace(/\.(?:js|d\.ts)$/u, ".ts");
    if (entry.isFile() && !inGit.has(source.replaceAll("\\", "/"))) {
      rmSync(path);
    }
  }
  await Bun.write(
    join(target, "package.json"),
    `${JSON.stringify(packageJson(), null, 2)}\n`,
  );
};

if (import.meta.main) {
  const target = join(ROOT, "dist/npm");
  rmSync(target, { recursive: true, force: true });
  await buildPackage(target);
  console.log(target);
}
