import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/** Bump when the compile flags or binary layout change. */
const FORMAT_VERSION = "suco-bin-v2";
const FILES = ["bun.lock", "package.json", "tsconfig.json"] as const;
/** All folders that can be in the binary. A change in another folder does not make a new binary. */
const FOLDERS = ["packages", "providers"] as const;
/** The parts of a package that are not its sources. */
const NOT_SOURCE = /[\\/](?:tests|node_modules)[\\/]/u;

export const binaryDirectory = (root: string): string =>
  join(root, "node_modules", ".suco");

/** Expected path of the compiled binary for these sources, lockfile and Bun. */
export const binaryPath = (root: string): string | undefined => {
  if (process.platform !== "linux" && process.platform !== "darwin") {
    return undefined;
  }
  try {
    const sources = FOLDERS.flatMap((folder) =>
      readdirSync(join(root, folder), {
        recursive: true,
        withFileTypes: true,
      }),
    )
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((file) => !NOT_SOURCE.test(relative(root, file)))
      .sort((a, b) => a.localeCompare(b));
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(
      `${FORMAT_VERSION}\0${Bun.version}\0${Bun.revision}\0${process.platform}\0${process.arch}\0`,
    );
    for (const file of [...FILES.map((name) => join(root, name)), ...sources]) {
      const bytes = readFileSync(file);
      hasher.update(
        `${relative(root, file).replaceAll("\\", "/")}\0${String(bytes.byteLength)}\0`,
      );
      hasher.update(bytes);
    }
    return join(
      binaryDirectory(root),
      `suco-${hasher.digest("hex").slice(0, 24)}`,
    );
  } catch {
    return undefined;
  }
};

/** The binary for these sources, if there is one. A binary itself has none. */
export const currentBinary = (root: string): string | undefined => {
  const path = binaryPath(root);
  return path !== undefined && existsSync(path) ? path : undefined;
};

/** Replace this process with `binary`. It returns only if that fails. */
export const execBinary = (binary: string, args: ReadonlyArray<string>) => {
  try {
    process.execve?.(binary, [binary, ...args]);
  } catch {
    // Suco can always start from its sources, for example if the binary is gone by now.
  }
};
