/* oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned */
/**
 * Compile Suco for this computer, as a release has it: `dist/suco-linux-x64.tar.gz`. It
 * needs no Bun. mise finds the right file by the system and the processor in its name.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { compile } from "../plugins/build.ts";

const ROOT = resolve(import.meta.dir, "..");
const BUN_LICENCE = `https://raw.githubusercontent.com/oven-sh/bun/bun-v${Bun.version}/LICENSE.md`;

/** The licence of Bun, which is in the binary with the libraries that it lists. */
const bunLicence = HttpClient.get(BUN_LICENCE).pipe(
  Effect.flatMap(HttpClientResponse.filterStatusOk),
  Effect.flatMap((response) => response.text),
  Effect.map((text) => `# Bun ${Bun.version}\n\n${text}`),
  Effect.provide(FetchHttpClient.layer),
);

/** The licence of each package from npm that the binary contains. */
const packageLicences = async (): Promise<ReadonlyArray<string>> => {
  const { metafile } = await Bun.build({
    entrypoints: [join(ROOT, "packages/cli/src/main.ts")],
    root: ROOT,
    target: "bun",
    metafile: true,
  });
  const names = Object.keys(metafile?.inputs ?? {}).flatMap(
    (path) => /node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(path)?.[1] ?? [],
  );
  if (names.length === 0) {
    throw new Error("Bun does not say which packages the binary contains");
  }
  return Promise.all(
    [...new Set(names)].toSorted().map(async (name) => {
      const licence = Bun.file(join(ROOT, "node_modules", name, "LICENSE"));
      return `# ${name}\n\n${await licence.text()}`;
    }),
  );
};

const name = `suco-${process.platform}-${process.arch}`;
const folder = join(ROOT, "dist", name);
const archive = `${folder}.tar.gz`;

rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
if (!compile(ROOT, join(folder, "suco"), "inherit")) {
  throw new Error("Bun cannot compile Suco");
}
await Bun.write(
  join(folder, "NOTICES.md"),
  [await Effect.runPromise(bunLicence), ...(await packageLicences())].join(
    "\n\n",
  ),
);
const files = ["-C", folder, "suco", "NOTICES.md", "-C", ROOT, "LICENSE"];
const { exitCode, stderr } = Bun.spawnSync(["tar", "-czf", archive, ...files]);
if (exitCode !== 0) {
  throw new Error(`tar failed\n${String(stderr)}`);
}
console.log(archive);
