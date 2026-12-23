import { Database } from "bun:sqlite";
import type { ListOptions, ObjectStorage } from "alchemy/Workers/ObjectHost";
import {
  Context,
  type Duration,
  Effect,
  Exit,
  Predicate,
  Ref,
  Schedule,
  Schema,
  Semaphore,
} from "effect";

/** How long one operation waits for the lock of another process. */
const PATIENCE = "1 second";

/** How long a process waits for its turn to start. */
const TURN = "5 seconds";

const SCHEMA = `
  PRAGMA busy_timeout = 0;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS entries (
    object TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (object, key)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS jobs (
    object TEXT NOT NULL,
    callback TEXT NOT NULL,
    id TEXT NOT NULL,
    due INTEGER NOT NULL,
    payload TEXT NOT NULL,
    progress INTEGER,
    attempts INTEGER NOT NULL,
    version TEXT NOT NULL,
    PRIMARY KEY (object, callback, id)
  ) WITHOUT ROWID;
`;

/** True for the fiber that holds the write transaction. */
const InTransaction = Context.Reference<boolean>("suco/storage/InTransaction", {
  defaultValue: () => false,
});

export const encodeJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown),
);

// oxlint-disable-next-line effecttsgo/global-json, typescript/no-unsafe-return -- ObjectStorage is generic: the caller names the type of the JSON that it stored
export const parseJson = <T>(text: string): T => JSON.parse(text);

/** The first string after every string that starts with `prefix`. */
const afterPrefix = (prefix: string) =>
  prefix.slice(0, -1) +
  String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);

/** Names one job: `id` is unique for the object's `callback`. */
export interface JobKey {
  readonly object: string;
  readonly callback: string;
  readonly id: string;
}

export interface Job extends JobKey {
  readonly due: number;
  /** JSON. */
  readonly payload: string;
  readonly progress: number | null;
}

/** `version` changes each time the job is scheduled. */
export interface StoredJob extends Job {
  readonly attempts: number;
  readonly version: string;
}

class DatabaseFailed extends Schema.TaggedError<DatabaseFailed>()(
  "DatabaseFailed",
  { reason: Schema.String, locked: Schema.Boolean },
) {
  override get message() {
    return this.reason;
  }
}

export const isDatabaseFailed = Schema.is(DatabaseFailed);

const sqlite = <A>(work: () => A) =>
  Effect.try({
    try: work,
    catch: (error) =>
      DatabaseFailed.make({
        reason: String(error),
        // SQLITE_BUSY has variants, such as SQLITE_BUSY_RECOVERY.
        locked:
          Predicate.hasProperty(error, "code") &&
          String(error.code).startsWith("SQLITE_BUSY"),
      }),
  });

/**
 * Try again while another process holds the file. SQLite can wait by itself,
 * but it stops every fiber of this process until it has the lock.
 */
const whenFree = <A, R>(
  work: Effect.Effect<A, DatabaseFailed, R>,
  duration: Duration.Input = PATIENCE,
) =>
  work.pipe(
    Effect.retry({
      schedule: Schedule.spaced("5 millis").pipe(
        Schedule.jittered,
        Schedule.upTo({ duration }),
      ),
      while: ({ locked }) => locked,
    }),
  );

/**
 * Run work while no other process does so with the same `file`. SQLite frees the
 * lock if this process stops. If the wait is too long, work runs without a turn.
 */
export const takeTurns = Effect.fnUntraced(function* (file: string) {
  const inTurn = yield* Ref.make(true);
  const hold = Effect.acquireRelease(
    sqlite(() => new Database(file, { create: true })),
    (db) =>
      Effect.sync(() => {
        db.close();
      }),
  ).pipe(
    Effect.flatMap((db) =>
      whenFree(
        sqlite(() => db.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE")),
        TURN,
      ),
    ),
    Effect.catch(({ reason }) =>
      Ref.set(inTurn, false).pipe(
        Effect.andThen(
          Effect.logWarning(`Suco starts without its turn on ${file}`, reason),
        ),
      ),
    ),
  );
  return <A, E, R>(work: Effect.Effect<A, E, R>) =>
    hold.pipe(
      Effect.when(Ref.get(inTurn)),
      Effect.andThen(work),
      Effect.scoped,
    );
});

/**
 * Key-value storage for many objects in one SQLite file. Several processes can
 * open the same file: `transaction` holds SQLite's write lock from its start,
 * so nothing it reads can change before it commits.
 */
export const openDatabase = (file: string) =>
  whenFree(
    sqlite(() => {
      const db = new Database(file, { create: true, strict: true });
      try {
        db.exec(SCHEMA);
      } catch (error) {
        db.close();
        throw error;
      }
      return access(db);
    }),
  );

const access = (db: Database) => {
  const lock = Semaphore.makeUnsafe(1);

  const select = db.query<{ value: string }, [string, string]>(
    "SELECT value FROM entries WHERE object = ? AND key = ?",
  );
  const upsert = db.query<never, [string, string, string]>(
    "INSERT INTO entries VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value",
  );
  const remove = db.query<never, [string, string]>(
    "DELETE FROM entries WHERE object = ? AND key = ?",
  );

  /**
   * Other fibers share the connection, so they wait for an open transaction.
   * They do not wait while this process tries to open one.
   */
  const run = <A>(work: () => A): Effect.Effect<A> =>
    Effect.flatMap(InTransaction, (inside) =>
      inside
        ? sqlite(work).pipe(Effect.orDie)
        : whenFree(lock.withPermit(sqlite(work))).pipe(Effect.orDie),
    );

  const rollback = Effect.sync(() => {
    if (db.inTransaction) {
      db.exec("ROLLBACK");
    }
  });
  const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(InTransaction, (inside) =>
      inside
        ? effect
        : whenFree(
            lock.withPermit(
              Effect.acquireUseRelease(
                sqlite(() => db.exec("BEGIN IMMEDIATE")),
                () =>
                  effect.pipe(
                    Effect.provideService(InTransaction, true),
                    Effect.exit,
                  ),
                (_, exit) =>
                  Exit.isSuccess(exit) && Exit.isSuccess(exit.value)
                    ? sqlite(() => db.exec("COMMIT")).pipe(
                        Effect.orDie,
                        Effect.onError(() => rollback),
                      )
                    : rollback,
              ),
            ),
          ).pipe(Effect.orDie, Effect.flatten),
    );

  const storageOf = (object: string): ObjectStorage => {
    const erase = (key: string) => remove.run(object, key).changes > 0;
    function erased(key: string): Effect.Effect<boolean>;
    function erased(keys: ReadonlyArray<string>): Effect.Effect<number>;
    function erased(keys: string | ReadonlyArray<string>) {
      return typeof keys === "string"
        ? run(() => erase(keys))
        : transaction(run(() => keys.filter(erase).length));
    }
    return {
      get: <T>(key: string) =>
        run(() => {
          const row = select.get(object, key);
          return row === null ? undefined : parseJson<T>(row.value);
        }),
      put: (
        keys: string | Readonly<Record<string, unknown>>,
        value?: unknown,
      ) =>
        Effect.forEach(
          Object.entries(typeof keys === "string" ? { [keys]: value } : keys),
          ([key, entry]) =>
            encodeJson(entry).pipe(
              Effect.orDie,
              Effect.map((json) => [key, json] as const),
            ),
        ).pipe(
          Effect.flatMap((entries) =>
            transaction(
              run(() => {
                for (const [key, json] of entries) {
                  upsert.run(object, key, json);
                }
              }),
            ),
          ),
        ),
      delete: erased,
      list: <T>(options: ListOptions = {}) =>
        run(() => {
          const {
            prefix = "",
            start = "",
            startAfter = "",
            end,
            limit = -1,
            reverse,
          } = options;
          const bounds = ["object = ?", "key >= ?", "key >= ?", "key > ?"];
          const values = [object, prefix, start, startAfter];
          for (const bound of [
            end,
            prefix === "" ? undefined : afterPrefix(prefix),
          ]) {
            if (bound !== undefined) {
              bounds.push("key < ?");
              values.push(bound);
            }
          }
          const rows = db
            .query<{ key: string; value: string }, Array<string | number>>(
              `SELECT key, value FROM entries WHERE ${bounds.join(" AND ")}
               ORDER BY key ${reverse === true ? "DESC" : "ASC"} LIMIT ?`,
            )
            .all(...values, limit);
          return new Map(
            rows.map(({ key, value }) => [key, parseJson<T>(value)]),
          );
        }),
      transaction,
    };
  };

  const selectJob = db.query<StoredJob, [string, string, string]>(
    "SELECT * FROM jobs WHERE object = ? AND callback = ? AND id = ?",
  );
  const selectDue = db.query<StoredJob, [number]>(
    "SELECT * FROM jobs WHERE due <= ?",
  );
  // An older schedule that arrives late does not replace newer work.
  const upsertJob = db.query<
    never,
    [string, string, string, number, string, number | null]
  >(
    `INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, 0, hex(randomblob(8)))
     ON CONFLICT DO UPDATE SET
       due = excluded.due,
       payload = excluded.payload,
       progress = coalesce(excluded.progress, progress),
       attempts = 0,
       version = excluded.version
     WHERE coalesce(excluded.progress >= progress, TRUE)`,
  );
  const removeJob = db.query<never, [string, string, string]>(
    "DELETE FROM jobs WHERE object = ? AND callback = ? AND id = ?",
  );
  // These two leave a job alone that was scheduled again while it ran.
  const finishJob = db.query<never, [string, string, string, string]>(
    "DELETE FROM jobs WHERE object = ? AND callback = ? AND id = ? AND version = ?",
  );
  const delayJob = db.query<never, [number, string, string, string, string]>(
    `UPDATE jobs SET due = ?, attempts = attempts + 1
     WHERE object = ? AND callback = ? AND id = ? AND version = ?`,
  );
  const jobs = {
    dueAt: (time: number) => run(() => selectDue.all(time)),
    find: ({ object, callback, id }: JobKey) =>
      run(() => selectJob.get(object, callback, id)),
    schedule: ({ object, callback, id, due, payload, progress }: Job) =>
      run(() => {
        upsertJob.run(object, callback, id, due, payload, progress);
      }),
    cancel: ({ object, callback, id }: JobKey) =>
      run(() => {
        removeJob.run(object, callback, id);
      }),
    finish: ({ object, callback, id, version }: StoredJob) =>
      run(() => {
        finishJob.run(object, callback, id, version);
      }),
    delay: ({ object, callback, id, version }: StoredJob, due: number) =>
      run(() => {
        delayJob.run(due, object, callback, id, version);
      }),
  };

  return {
    storageOf,
    jobs,
    /** Run work that a transaction starts but does not own. */
    detached: Effect.provideService(InTransaction, false),
    close: Effect.sync(() => {
      db.close();
    }),
  };
};

export type ObjectDatabase = ReturnType<typeof access>;
