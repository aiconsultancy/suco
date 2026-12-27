import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { binaryPath } from "../packages/cli/src/binary.ts";
import { bunFlags } from "./flags.ts";

/** After this time, a build that has not finished never will. */
const BUILD_MS = 10 * 60 * 1000;

const COMPILE_FLAGS = [
  "--compile",
  "--format=esm",
  "--bytecode",
  "--minify",
  "--splitting",
  // Most code of a short command runs only a few times, so to optimise it takes longer than to run it.
  "--compile-jit-policy=100",
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig",
  "--no-compile-autoload-tsconfig",
  "--no-compile-autoload-package-json",
] as const;

const discard = (path: string) => {
  try {
    rmSync(path, { force: true });
  } catch {
    // This process cannot use that folder, which is also why the build failed.
  }
};

/** Remove the binaries of other versions, and what a stopped build left. */
const removeOthers = (directory: string, current: string) => {
  const started = performance.timeOrigin + performance.now() - BUILD_MS;
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    // Another build can remove or rename its file at any time.
    const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    const isOld = name.startsWith("suco-") || Number(modified) < started;
    if (path !== current && isOld) {
      rmSync(path, { force: true });
    }
  }
};

/** Compile the sources in `root` to the file `outfile`, and say if this worked. */
const compile = (root: string, outfile: string, ...flags: Array<string>) =>
  Bun.spawnSync(
    [
      process.execPath,
      ...bunFlags(root),
      "build",
      join(root, "packages/cli/src/main.ts"),
      ...COMPILE_FLAGS,
      "--outfile",
      outfile,
      ...flags,
    ],
    { cwd: root, stdin: "ignore", stdout: "ignore", stderr: "inherit" },
  ).exitCode === 0;

/**
 * Compile Suco for later starts, and get the path of the binary. Without one,
 * Suco runs from source, so a failure needs no message.
 */
export const buildBinary = (root: string): string | undefined => {
  const target = binaryPath(root);
  if (target === undefined || existsSync(target)) {
    return target;
  }
  const directory = dirname(target);
  const temp = join(directory, `.${String(process.pid)}.tmp`);
  try {
    mkdirSync(directory, { recursive: true });
    const isCompiled = compile(root, temp);
    // The sources can change during the build.
    if (isCompiled && binaryPath(root) === target) {
      // Two builds at once are both complete, so either can be the last.
      renameSync(temp, target);
      removeOthers(directory, target);
      return target;
    }
  } catch {
    // For example, Suco cannot write in its own folder.
  }
  discard(temp);
  return undefined;
};

/** Build in another process, which goes on when this one stops. */
export const startBackgroundBuild = (root: string): void => {
  try {
    Bun.spawn(
      [process.execPath, ...bunFlags(root), join(root, "plugins", "build.ts")],
      {
        cwd: root,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        detached: true,
      },
    ).unref();
  } catch {
    // Harmless: Suco runs from source.
  }
};

// Without a file, this makes the binary of the plugins. `build-binary` gives one.
if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const [outfile, ...flags] = process.argv.slice(2);
  const isBuilt =
    outfile === undefined
      ? // Some systems have none, and there Suco always runs from source.
        binaryPath(root) === undefined || buildBinary(root) !== undefined
      : compile(root, outfile, ...flags);
  process.exitCode = isBuilt ? 0 : 1;
}
