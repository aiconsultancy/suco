import { Effect, FileSystem, Path, Schema } from "effect";
import { Digest } from "effect/crypto";

const FILE = ".origin.json";

/** Where an ability comes from. It is in the folder of the ability. */
const Origin = Schema.Struct({
  repository: Schema.String,
  /** Only if it comes from another repository. */
  commit: Schema.optionalKey(Schema.String),
  /** Of all files when they were added, to see if the user changed them. */
  digest: Schema.String,
  needs: Schema.String.pipe(Schema.Array, Schema.optionalKey),
}).pipe(Schema.fromJsonString);

/** One value for the names and contents of all files in `folder`. */
export const digestOf = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const { digestHex } = yield* Digest.Digest;
  const entries = yield* fs.readDirectory(folder, { recursive: true });
  const lines: Array<string> = [];
  for (const entry of entries.toSorted()) {
    const path = paths.join(folder, entry);
    const { type } = yield* fs.stat(path);
    if (type === "File" && entry !== FILE) {
      const contents = yield* fs.readFile(path);
      lines.push(`${yield* digestHex(Digest.sha256, contents)}  ${entry}\n`);
    }
  }
  return yield* digestHex(
    Digest.sha256,
    new TextEncoder().encode(lines.join("")),
  );
});

/** Write in `folder` where it comes from. */
export const writeOrigin = Effect.fnUntraced(function* (
  folder: string,
  from: { readonly repository: string; readonly commit?: string },
  needs: ReadonlyArray<string> = [],
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const digest = yield* digestOf(folder);
  const text = yield* Schema.encodeEffect(Origin)({ ...from, digest, needs });
  yield* fs.writeFileString(paths.join(folder, FILE), `${text}\n`);
});

/** Where `folder` comes from, and the digest that its files had then. */
export const readOrigin = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const text = yield* fs.readFileString(paths.join(folder, FILE));
  return yield* Schema.decodeEffect(Origin)(text);
});
