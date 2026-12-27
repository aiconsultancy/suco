import type { Database } from "bun:sqlite";
import { Effect, FileSystem, Path } from "effect";
import { type DatabaseFailed, StorageUnavailable } from "../errors.ts";
import { openDatabase } from "./database.ts";

/** Do some work with SQLite in one go. It runs again if the file was locked. */
export type LocalDatabase = <A>(
  work: (database: Database) => A,
) => Effect.Effect<A, DatabaseFailed>;

export interface LocalFile {
  /** An absolute path. It is created if it does not exist. */
  readonly directory: string;
  /** The file is `<name>.sqlite`. */
  readonly name: string;
}

/** Create the file, if it does not exist, for this user only. */
const PRIVATE = { flag: "a", mode: 0o600 } as const;

/** A SQLite file that other processes can use at the same time. */
export const localDatabase = Effect.fnUntraced(
  function* ({
    directory,
    name,
    schema,
  }: LocalFile & { readonly schema: string }) {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const file = paths.join(directory, `${name}.sqlite`);
    // SQLite makes its other files with the mode of this one.
    yield* fs.writeFileString(file, "", PRIVATE);
    const database: LocalDatabase = yield* openDatabase(file, schema);
    return database;
  },
  (open, { directory }) =>
    open.pipe(
      Effect.mapError(({ message }) =>
        StorageUnavailable.make({ directory, reason: message }),
      ),
    ),
);

/** A SQLite database that is lost when the scope closes. */
export const memoryDatabase = (schema: string) =>
  openDatabase(":memory:", schema).pipe(
    Effect.map((database): LocalDatabase => database),
    Effect.orDie,
  );
