import { Effect, FileSystem, Path, Schema } from "effect";
import { makeRun } from "suco/commands";
import { ReplaceFile } from "suco/files";
import { BuildPackage, PackageNotBuilt } from "./contract.ts";

const PACKAGE = "@aiconsultancy/suco";
const TARGET = "dist/npm";
const CONTENTS = [
  "packages/*/src/**",
  "providers/*/index.ts",
  "providers/*/{src,client}/**",
  "abilities/**",
  "plugins/*.ts",
  "skills/**",
  "examples/README.md",
  "examples/.agents/**",
  "bunfig.toml",
  "tsconfig.json",
  "LICENSE",
  "README.md",
].map((pattern) => new Bun.Glob(pattern));

/** These use the loader and the SQLite of Bun, so there is no other way to run them. */
const ONLY_BUN = ["./library", "./local"];

const Names = Schema.Record(Schema.String, Schema.String);
const Manifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  description: Schema.String,
  homepage: Schema.String,
  license: Schema.String,
  repository: Names,
  type: Schema.String,
  bin: Names,
  exports: Names,
  dependencies: Schema.StructWithRest(
    Schema.Struct({ effect: Schema.String }),
    [Names],
  ),
  peerDependencies: Names,
  peerDependenciesMeta: Schema.Json,
});
const decodeManifest = Schema.decodeEffect(Schema.fromJsonString(Manifest));
const encodeJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Json, { space: 2 }),
);

const entryOf = (name: string, source: string) => {
  // These are not libraries.
  if (name === "./server" || !source.endsWith(".ts")) {
    return source;
  }
  const path = source.replace("./", "./lib/").replace(/\.ts$/u, "");
  const entry = { types: `${path}.d.ts`, bun: source };
  return ONLY_BUN.includes(name) ? entry : { ...entry, default: `${path}.js` };
};

/**
 * The `package.json` of the package. The one of the repository stays as it is, because
 * `bun add github:aiconsultancy/suco` installs the sources without a build.
 */
const published = ({
  dependencies: { effect, ...dependencies },
  ...manifest
}: typeof Manifest.Type) => ({
  ...manifest,
  name: PACKAGE,
  exports: Object.fromEntries(
    Object.entries(manifest.exports).map(([name, source]) => [
      name,
      entryOf(name, source),
    ]),
  ),
  dependencies,
  // A program and Suco must use the same copy of Effect.
  peerDependencies: { ...manifest.peerDependencies, effect: `~${effect}` },
});

export const BuildPackageImplementation = BuildPackage.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const run = yield* makeRun;
    const replaceFile = yield* ReplaceFile;

    return () =>
      Effect.gen(function* () {
        const manifest = yield* decodeManifest(
          yield* fs.readFileString("package.json"),
        );
        if (manifest.name !== "suco") {
          return yield* PackageNotBuilt.make({
            reason: "This is not the top folder of the Suco repository",
          });
        }
        // Only files that are in Git, so that no private or unfinished file gets out.
        const tracked = yield* run("git", "ls-files", "-z");
        const files = tracked
          .split("\0")
          .filter((file) => CONTENTS.some((pattern) => pattern.match(file)));
        yield* fs.remove(TARGET, { recursive: true, force: true });
        yield* Effect.forEach(files, (file) => {
          const copy = paths.join(TARGET, file);
          return fs
            .makeDirectory(paths.dirname(copy), { recursive: true })
            .pipe(Effect.andThen(fs.copyFile(file, copy)));
        });

        const lib = paths.join(TARGET, "lib");
        const compiler = ["x", "--bun", "--no-install", "effect-tsgo", "tsc"];
        const project = ["--project", "tsconfig.build.json", "--outDir", lib];
        yield* run("bun", ...compiler, ...project);
        // TypeScript also compiles files that are not in Git.
        const compiled = yield* fs.readDirectory(lib, { recursive: true });
        const isExtra = (file: string) => {
          const source = file.replace(/\.(?:js|d\.ts)$/u, ".ts");
          return (
            source !== file && !files.includes(source.replaceAll("\\", "/"))
          );
        };
        const extra = compiled.filter(isExtra);
        yield* Effect.forEach(extra, (file) =>
          fs.remove(paths.join(lib, file)),
        );

        // Self-imports must resolve through the published package's own exports.
        // Leave ability imports in examples and the loader's module keys as "suco".
        const output = yield* fs.readDirectory(TARGET, { recursive: true });
        const modules = output.filter((file) => {
          const path = file.replaceAll("\\", "/");
          // These imports are text for the generated ability, not self-imports.
          return (
            /^(?:lib|packages|plugins|providers)\/.*\.[jt]s$/u.test(path) &&
            !/\/create-ability\/templates\.[jt]s$/u.test(path)
          );
        });
        yield* Effect.forEach(
          modules,
          Effect.fnUntraced(function* (file) {
            const path = paths.join(TARGET, file);
            const source = yield* fs.readFileString(path);
            const scoped = source.replace(
              /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])suco(?=\/|["'])/gu,
              "$1$2" + PACKAGE,
            );
            if (scoped !== source) {
              yield* fs.writeFileString(path, scoped);
            }
          }),
        );

        yield* replaceFile({
          path: paths.join(TARGET, "package.json"),
          contents: `${yield* encodeJson(published(manifest))}\n`,
        });
        return { folder: TARGET, version: manifest.version };
      }).pipe(
        Effect.catchTags({
          PlatformError: ({ message }) =>
            PackageNotBuilt.make({ reason: message }),
          SchemaError: ({ message }) =>
            PackageNotBuilt.make({ reason: message }),
        }),
      );
  }),
);
