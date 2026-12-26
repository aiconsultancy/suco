import {
  Array,
  Cause,
  Clock,
  Duration,
  Effect,
  Layer,
  Ref,
  Schema,
  Struct,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { SqlClient } from "effect/sql/SqlClient";
import {
  filtersOf,
  HISTORY_LIMIT,
  readHistory,
  recordWith,
  rootRunsOf,
  RunLog,
  type RunQuery,
  StoredRun,
  warnNotRecorded,
} from "suco/runs";

/** How long an ability waits for its history. */
const PATIENCE = "3 seconds";

/** D1 takes at most 100 values in one statement, and a run has seven. */
const ROWS = 14;

const CHECK_EVERY = Duration.toMillis("1 hour");

const decodeRuns = Schema.decodeUnknownEffect(Schema.Array(StoredRun));

/** IDs start with the time of the run, so an ID sorts after each older one. */
const idAt = (millis: number) => {
  const hex = Math.max(0, millis).toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}`;
};

/**
 * Keep the history of runs in the SQL database of a program, for `keepFor`.
 *
 * A Cloudflare Worker cannot work after its answer, so an ability waits for this.
 * To make that short, it writes only when a root run starts, and when it ends with
 * all its steps.
 */
export const sqlHistory = (
  options: { readonly keepFor?: Duration.Input } = {},
) =>
  Layer.effect(
    RunLog,
    Effect.gen(function* () {
      const keepFor = Duration.toMillis(options.keepFor ?? "30 days");
      // oxlint-disable-next-line effecttsgo/unstable-api-usage -- Alchemy provides its databases as this, and the Effect version is pinned
      const sql = (yield* SqlClient).withoutTransforms();
      const random = yield* SecureRandom.SecureRandom;
      const table = sql("suco_runs");
      const callers = sql("suco_callers");
      const checkAt = yield* Ref.make(0);
      /** The runs of each root run that has not ended, by ID. */
      const trees = new Map<string, Map<string, StoredRun>>();

      // A Worker has no database while it loads, so this happens at the first use.
      const prepare = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (now < (yield* Ref.get(checkAt))) {
          return;
        }
        yield* sql`CREATE TABLE IF NOT EXISTS ${table} (
          ${sql("rootId")} TEXT NOT NULL,
          ${sql("runId")} TEXT NOT NULL,
          ${sql("parentId")} TEXT,
          ${sql("ability")} TEXT NOT NULL,
          ${sql("startedAt")} TEXT NOT NULL,
          ${sql("status")} TEXT NOT NULL,
          ${sql("reason")} TEXT,
          PRIMARY KEY (${sql("rootId")}, ${sql("runId")})
        )`;
        yield* sql`CREATE INDEX IF NOT EXISTS ${sql("suco_runs_of_ability")}
          ON ${table} (${sql("ability")}, ${sql("rootId")})`;
        yield* sql`CREATE TABLE IF NOT EXISTS ${callers} (
          ${sql("rootId")} TEXT PRIMARY KEY,
          ${sql("session")} TEXT,
          ${sql("trace")} TEXT
        )`;
        const oldest = idAt(now - keepFor);
        yield* sql`DELETE FROM ${table} WHERE ${sql("rootId")} < ${oldest}`;
        yield* sql`DELETE FROM ${callers} WHERE ${sql("rootId")} < ${oldest}`;
        yield* Ref.set(checkAt, now + Math.min(CHECK_EVERY, keepFor));
      });

      const write = (runs: ReadonlyArray<StoredRun>) =>
        Effect.forEach(
          Array.chunksOf(runs, ROWS),
          (rows) => sql`INSERT INTO ${table} ${sql.insert(
            Array.map(rows, Struct.omit(["session", "trace"])),
          )}
            ON CONFLICT (${sql("rootId")}, ${sql("runId")}) DO UPDATE SET
              ${sql("status")} = excluded.${sql("status")},
              ${sql("reason")} = excluded.${sql("reason")}
            WHERE ${table}.${sql("status")} = 'running'`,
          { discard: true },
        );

      const writeCaller = ({ rootId, session, trace }: StoredRun) =>
        (session ?? trace) === null
          ? Effect.void
          : sql`INSERT INTO ${callers} ${sql.insert({ rootId, session, trace })}
              ON CONFLICT (${sql("rootId")}) DO NOTHING`;

      const save = (run: StoredRun) =>
        Effect.gen(function* () {
          // Other runs can change `trees` only while this one waits.
          const { ability, rootId, runId } = run;
          const isRoot = runId === String(rootId);
          const tree = trees.get(rootId) ?? new Map<string, StoredRun>();
          if (!isRoot && !trees.has(rootId)) {
            return yield* warnNotRecorded(ability, "Its root run has ended");
          }
          // A run starts once, and ends once after that.
          const before = tree.get(runId)?.status;
          if (before !== (run.status === "running" ? undefined : "running")) {
            return;
          }
          if (isRoot) {
            // The root run goes last. If a write stops halfway, the stored root run has not ended.
            tree.delete(runId);
          }
          tree.set(runId, run);
          if (!isRoot) {
            return;
          }
          if (run.status === "running") {
            trees.set(rootId, tree);
          } else {
            trees.delete(rootId);
          }
          yield* prepare.pipe(
            Effect.andThen(
              // The end writes the caller again, because the first write can fail.
              Effect.all([write([...tree.values()]), writeCaller(run)], {
                concurrency: "unbounded",
                discard: true,
              }),
            ),
            // Nothing else can interrupt the record of a run, but this limit can.
            Effect.interruptible,
            Effect.timeout(PATIENCE),
            Effect.orDie,
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) => warnNotRecorded(ability, Cause.squash(cause)),
            ),
          );
        });

      const withCallers = sql`${table}
        LEFT JOIN ${callers} USING (${sql("rootId")})`;
      const latest = (query: RunQuery) =>
        prepare.pipe(
          Effect.andThen(
            sql`SELECT * FROM ${withCallers} WHERE ${sql("rootId")} IN (
              SELECT DISTINCT ${sql("rootId")} FROM ${withCallers}
              WHERE ${sql.and(
                filtersOf(query).map(
                  ({ column, value }) => sql`${sql(column)} = ${value}`,
                ),
              )}
              ORDER BY ${sql("rootId")} DESC LIMIT ${query.limit ?? HISTORY_LIMIT}
            ) ORDER BY ${sql("rootId")}, ${sql("runId")}`,
          ),
          Effect.flatMap(decodeRuns),
          Effect.map(rootRunsOf),
        );

      return RunLog.of({
        record: recordWith(random, save),
        recent: (query) => readHistory(latest(query)),
      });
    }),
  ).pipe(Layer.provide(SecureRandom.layerWebCrypto));
