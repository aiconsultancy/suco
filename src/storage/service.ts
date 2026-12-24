import type { Database } from "bun:sqlite";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { type DatabaseFailed, StorageUnavailable } from "./errors.ts";
import { openDatabase } from "./internal/database.ts";

/** Do some work with SQLite, in one piece. It can run again, if it was locked. */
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
    // SQLite gives its other files the mode of this one.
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
  const writeTo = (
    use: LocalDatabase,
    key: string,
    value: Option.Option<unknown>,
  ) =>
    value.pipe(
      Option.match({
        onNone: () =>
          use((db) => {
            db.query("DELETE FROM entries WHERE object = ? AND key = ?").run(
              group,
              key,
            );
          }),
        onSome: (content) =>
          encodeJson(content).pipe(
            Effect.flatMap((json) =>
              use((db) => {
                db.query(
                  `INSERT INTO entries VALUES (?, ?, ?)
                   ON CONFLICT DO UPDATE SET value = excluded.value`,
                ).run(group, key, json);
              }),
            ),
          ),
      }),
      Effect.andThen(use((db) => db.exec("COMMIT"))),
      failed,
    );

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
    modify: <A, E>(
      key: string,
      change: (
        stored: Option.Option<unknown>,
      ) => Effect.Effect<readonly [A, Option.Option<unknown>], E>,
    ) =>
      open.pipe(
        Effect.flatMap((use) =>
          use((db) => db.exec("BEGIN IMMEDIATE")).pipe(
            failed,
            Effect.andThen(readFrom(use, key)),
            Effect.flatMap(change),
            Effect.flatMap(([result, next]) =>
              writeTo(use, key, next).pipe(Effect.as(result)),
            ),
          ),
        ),
        Effect.scoped,
      ),
  };
};
