import { Database } from "bun:sqlite";
import { Effect, Predicate, Schedule } from "effect";
import { DatabaseFailed } from "../errors.ts";

/** How long some work waits for the lock of another process. */
const PATIENCE = "1 second";

const SETTINGS = `
  PRAGMA busy_timeout = 0;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
`;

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
  }).pipe(
    // SQLite can wait by itself, but that stops every fiber of this process.
    Effect.retry({
      schedule: Schedule.spaced("5 millis").pipe(
        Schedule.jittered,
        Schedule.upTo({ duration: PATIENCE }),
      ),
      while: ({ locked }) => locked,
    }),
  );

/**
 * Use a SQLite database until the scope closes. A piece of work runs in one go, without a pause in
 * which another fiber could see an open transaction. It runs again if another process has the lock.
 */
export const openDatabase = (file: string, schema: string) =>
  Effect.acquireRelease(
    sqlite(() => {
      const db = new Database(file, { create: true, strict: true });
      try {
        db.exec(SETTINGS + schema);
      } catch (error) {
        db.close();
        throw error;
      }
      return db;
    }),
    (db) =>
      Effect.sync(() => {
        db.close();
      }),
  ).pipe(
    Effect.map(
      (db) =>
        <A>(work: (database: Database) => A) =>
          sqlite(() => work(db)),
    ),
  );
