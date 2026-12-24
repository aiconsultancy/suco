import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/** Bump when the compile flags or binary layout change. */
const FORMAT_VERSION = "suco-bin-v1";
const FILES = ["bun.lock", "package.json", "tsconfig.json"] as const;
/** All that can be in the binary. If a folder is not here, a change in it is not used. */
const FOLDERS = ["packages", "providers"] as const;
/** What a package has besides its sources. */
const NOT_SOURCE = /[\\/](?:tests|node_modules)[\\/]/u;
/** Where `execv` is. Other systems cannot use the binary. */
const LIBC: Readonly<Record<string, ReadonlyArray<string>>> = {
  darwin: ["libSystem.B.dylib"],
  linux: ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1"],
};

export const binaryDirectory = (root: string): string =>
  join(root, "node_modules", ".suco");

/** Expected path of the compiled binary for these sources, lockfile and Bun. */
export const binaryPath = (root: string): string | undefined => {
  if (!(process.platform in LIBC)) {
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

/** Replace this process with `binary` via POSIX `execv`; returns on failure. */
export const execBinary = (
  binary: string,
  args: ReadonlyArray<string>,
  // oxlint-disable-next-line typescript/no-restricted-types -- this runs before Effect starts
): Promise<void> =>
  import("bun:ffi").then(({ dlopen, FFIType, ptr }) => {
    for (const lib of LIBC[process.platform] ?? []) {
      try {
        const { execv } = dlopen(lib, {
          execv: { args: [FFIType.cstring, FFIType.ptr], returns: FFIType.i32 },
        }).symbols;
        const buffers = [binary, ...args].map((arg) => Buffer.from(`${arg}\0`));
        const argv = new BigUint64Array(buffers.length + 1);
        for (const [i, buf] of buffers.entries()) {
          argv[i] = BigInt(ptr(buf));
        }
        if (buffers[0] !== undefined) {
          execv(buffers[0], ptr(argv));
        }
        return;
      } catch {
        // Try the next C library name.
      }
    }
  });
