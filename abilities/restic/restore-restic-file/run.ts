import { Effect, FileSystem, Path, Schema } from "effect";
import { makeExecute } from "suco/commands";
import { failed, inTime, makeRestic } from "../_restic/index.ts";
import { RestoreResticFile } from "./contract.ts";

const { fromJsonString, Int, optionalKey, Struct } = Schema;

/** restic leaves out a number that is 0. */
const Summary = fromJsonString(
  Struct({
    message_type: Schema.Literal("summary"),
    total_files: optionalKey(Int),
    total_bytes: optionalKey(Int),
  }),
);

export const RestoreResticFileImplementation = RestoreResticFile.implement(
  Effect.gen(function* () {
    const restic = yield* makeRestic;
    const execute = yield* makeExecute;
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return Effect.fn(
      function* (
        { snapshot, path, target, maxBytes = 1e9, timeoutSeconds },
        { secrets },
      ) {
        const place = paths.resolve(target);
        const there = yield* fs
          .readDirectory(place)
          .pipe(Effect.orElseSucceed(() => []));
        if (there.length > 0) {
          return yield* failed(`${place} is not empty`);
        }
        const around = yield* fs.makeTempDirectoryScoped({
          directory: paths.dirname(place),
          prefix: ".suco-restic-",
        });
        // Nobody can empty a folder that is only for reading, and a snapshot can have one.
        yield* Effect.addFinalizer(() =>
          Effect.ignore(execute("chmod", ["-R", "u+rwX", around])),
        );
        const draft = paths.join(around, "draft");

        const at = path.lastIndexOf("/") + 1;
        const name = path.slice(at);
        // Without the `\`, a name such as `[a]*.txt` stands for other files too.
        const pattern = `/${name.replaceAll(/[\\*?[]/gu, String.raw`\$&`)}`;
        const args = [`--target=${draft}`, `--include=${pattern}`];
        const from = `${snapshot}:${path.slice(0, at)}`;
        const restore = (...more: ReadonlyArray<string>) =>
          restic(secrets, ["restore", ...args, ...more, from], Summary);
        const work = Effect.gen(function* () {
          const { reply } = yield* restore("--dry-run");
          const { total_files: files, total_bytes: bytes = 0 } = reply;
          if (files === undefined) {
            return yield* failed(`There is no ${path} in it`);
          }
          if (bytes > maxBytes) {
            return yield* failed(`It has ${bytes} bytes, more than maxBytes`);
          }
          // It fails if one file is damaged or if the disk is full, but it counts this file as restored.
          const { problem } = yield* restore();
          return { restored: paths.join(place, name), bytes, problem };
        });
        const done = yield* inTime(work, timeoutSeconds);
        // This also refuses a link, a file, and a folder that got a file meanwhile. It is after the time limit,
        // because the limit could hide that it is done.
        yield* fs
          .rename(draft, place)
          .pipe(
            Effect.mapError(({ message }) =>
              failed(`${place} is not a new or empty folder: ${message}`),
            ),
          );
        return done;
      },
      Effect.scoped,
      Effect.catchTag("PlatformError", ({ message }) => failed(message)),
    );
  }),
);
