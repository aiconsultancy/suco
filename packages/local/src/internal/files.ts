import type { Database } from "bun:sqlite";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { type DatabaseFailed, StorageUnavailable } from "../errors.ts";
import { openDatabase } from "./database.ts";

/** Do some work with SQLite, without an interruption. It runs again if the file was locked. */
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

const VALUES = `
  CREATE TABLE IF NOT EXISTS entries (
    object TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (object, key)
  ) WITHOUT ROWID;
`;

const Json = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeEffect(Json);
const decodeJson = Schema.decodeEffect(Json);

/**
 * JSON values in a SQLite file, by `group` and key. Other processes can use the
 * same file. It is open only during an operation.
 */
export const localValues = <Err>({
  group,
  unavailable,
  ...file
}: LocalFile & {
  readonly group: string;
  readonly unavailable: (reason: string) => Err;
}) => {
  const failed = Effect.mapError((cause: { readonly message: string }) =>
    unavailable(cause.message),
  );
  const open = localDatabase({ ...file, schema: VALUES }).pipe(failed);
  const readFrom = (use: LocalDatabase, key: string) =>
    use((db) =>
      db
        .query<{ value: string }, [string, string]>(
          "SELECT value FROM entries WHERE object = ? AND key = ?",
        )
        .get(group, key),
    ).pipe(
      Effect.flatMap((row) =>
        row === null
          ? Effect.succeedNone
          : decodeJson(row.value).pipe(Effect.asSome),
      ),
      failed,
    );
  const writeTo = Effect.fnUntraced(function* (
    use: LocalDatabase,
    key: string,
    value: Option.Option<unknown>,
  ) {
    if (Option.isNone(value)) {
      yield* use((db) =>
        db
          .query("DELETE FROM entries WHERE object = ? AND key = ?")
          .run(group, key),
      );
    } else {
      const json = yield* encodeJson(value.value);
      yield* use((db) =>
        db
          .query(
            `INSERT INTO entries VALUES (?, ?, ?)
         ON CONFLICT DO UPDATE SET value = excluded.value`,
          )
          .run(group, key, json),
      );
    }
    yield* use((db) => db.exec("COMMIT"));
  }, failed);

  return {
    read: (key: string) =>
      open.pipe(
        Effect.flatMap((use) => readFrom(use, key)),
        Effect.scoped,
      ),
    /**
     * `change` gets the value, and returns a result with the new value. If it does
     * not end well, nothing changes: SQLite undoes that when the file closes.
     */
    modify: Effect.fnUntraced(function* <A, E>(
      key: string,
      change: (
        stored: Option.Option<unknown>,
      ) => Effect.Effect<readonly [A, Option.Option<unknown>], E>,
    ) {
      const use = yield* open;
      yield* use((db) => db.exec("BEGIN IMMEDIATE")).pipe(failed);
      const [result, next] = yield* change(yield* readFrom(use, key));
      yield* writeTo(use, key, next);
      return result;
    }, Effect.scoped),
  };
};
