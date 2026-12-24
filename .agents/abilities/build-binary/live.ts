import { Effect, FileSystem, Path, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { WriteFile } from "suco/files";
import { makeRun } from "../_commands/run.ts";
import { BinaryNotBuilt, BuildBinary } from "./contract.ts";

const PACKAGE = /^.*node_modules\/(?<name>(?:@[^/]+\/)?[^/]+)(?=\/)/u;

/** What Bun says of the files in the binary. */
const Contents = Schema.fromJsonString(
  Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Json) }),
);

/** The packages from npm in the binary: their folders, and their names. */
const packagesIn = (files: ReadonlyArray<string>) =>
  new Map(
    files.toSorted().flatMap((file) => {
      const found = PACKAGE.exec(file);
      return found === null
        ? []
        : [[found[0], found.groups?.["name"] ?? ""] as const];
    }),
  );

export const BuildBinaryLive = BuildBinary.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
    const http = yield* HttpClient.HttpClient;
    const run = yield* makeRun;
    const writeFile = yield* WriteFile;

    /** The licence of Bun, with those of the libraries in it. */
    const licenceOfBun = (version: string) =>
      http
        .get(
          `https://raw.githubusercontent.com/oven-sh/bun/bun-v${version}/LICENSE.md`,
        )
        .pipe(
          // oxlint-disable-next-line effecttsgo/unstable-api-usage -- as above
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(({ text }) => text),
          Effect.map((text) => `# Bun ${version}\n\n${text}`),
        );

    return () =>
      Effect.gen(function* () {
        // mise finds the right file by the system and the processor in its name.
        const folder = `dist/suco-${process.platform}-${process.arch}`;
        const archive = `${folder}.tar.gz`;
        const contents = paths.join(folder, "contents.json");
        yield* fs.remove(folder, { recursive: true, force: true });
        yield* fs.makeDirectory(folder, { recursive: true });
        yield* run(
          "bun",
          "plugins/build.ts",
          paths.join(folder, "suco"),
          `--metafile=${contents}`,
        );

        const bun = (yield* run("bun", "--version")).trim();
        const { inputs } = yield* Schema.decodeEffect(Contents)(
          yield* fs.readFileString(contents),
        );
        const packages = packagesIn(Object.keys(inputs));
        if (packages.size === 0) {
          return yield* BinaryNotBuilt.make({
            reason: "Bun does not say which packages the binary contains",
          });
        }
        const licences = yield* Effect.forEach(packages, ([directory, name]) =>
          fs
            .readFileString(paths.join(directory, "LICENSE"))
            .pipe(Effect.map((text) => `# ${name}\n\n${text}`)),
        );
        yield* writeFile({
          path: paths.join(folder, "NOTICES.md"),
          contents: [yield* licenceOfBun(bun), ...licences].join("\n\n"),
          overwrite: true,
        }).pipe(Effect.catchTag("FileExists", Effect.die));
        const files = ["-C", folder, "suco", "NOTICES.md"];
        yield* run("tar", "-czf", archive, "LICENSE", ...files);
        return { archive, bun, packages: [...packages.values()] };
      }).pipe(
        Effect.catchTags({
          HttpClientError: ({ message }) =>
            BinaryNotBuilt.make({ reason: message }),
          PlatformError: ({ message }) =>
            BinaryNotBuilt.make({ reason: message }),
          SchemaError: ({ message }) =>
            BinaryNotBuilt.make({ reason: message }),
        }),
      );
  }),
);
