import { Effect, FileSystem, Schema } from "effect";
import { makeRun } from "suco/commands";
import { FetchEffectSource, SourceNotFetched } from "./contract.ts";

const TARGET = ".local/effect";
const Installed = Schema.fromJsonString(
  Schema.Struct({ version: Schema.String }),
);

const refuse = (reason: string) =>
  SourceNotFetched.make({
    reason: `${TARGET} ${reason}. Remove it and run this again.`,
  });

export const FetchEffectSourceImplementation = FetchEffectSource.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const run = yield* makeRun;
    const gitThere = (...args: ReadonlyArray<string>) =>
      run("git", "-C", TARGET, ...args);

    return () =>
      Effect.gen(function* () {
        const { version } = yield* Schema.decodeEffect(Installed)(
          yield* fs.readFileString("node_modules/effect/package.json"),
        );
        const tag = `effect@${version}`;
        const done = { folder: TARGET, tag };
        if (!(yield* fs.exists(TARGET))) {
          const from = ["https://github.com/Effect-TS/effect", TARGET];
          const only = ["--quiet", "--depth", "1", "--branch", tag];
          yield* run("git", "clone", ...only, ...from);
          return done;
        }
        // Without this, Git takes the repository of the project.
        if (!(yield* fs.exists(`${TARGET}/.git`))) {
          return yield* refuse("is not a Git checkout");
        }
        const tags = yield* gitThere("tag", "--points-at", "HEAD");
        if (!tags.split("\n").includes(tag)) {
          return yield* refuse(`is not at ${tag}`);
        }
        const changes = yield* gitThere("status", "--porcelain");
        return changes === "" ? done : yield* refuse("has local changes");
      }).pipe(
        Effect.catchTags({
          PlatformError: ({ message }) =>
            SourceNotFetched.make({ reason: message }),
          SchemaError: ({ message }) =>
            SourceNotFetched.make({ reason: message }),
        }),
      );
  }),
);
