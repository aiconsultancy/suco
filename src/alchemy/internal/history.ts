import {
  Array,
  Cause,
  Clock,
  DateTime,
  Duration,
  Effect,
  Layer,
  Ref,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { SqlClient } from "effect/sql/SqlClient";
import {
  readHistory,
  recordWith,
  Run,
  type RunChange,
  RunLog,
  RunNode,
  warnNotRecorded,
} from "../../runs/service.ts";

/** How many root runs the history of an ability shows. */
const HISTORY_LIMIT = 5;

/** How long an ability waits for its history. */
const PATIENCE = "3 seconds";

/** D1 takes at most 100 values in one statement, and a run has seven. */
const ROWS = 14;

const CHECK_EVERY = Duration.toMillis("1 hour");

const decodeRuns = Schema.decodeUnknownEffect(Schema.Array(RunNode));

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
      const checkAt = yield* Ref.make(0);
      /** The runs of each root run that has not ended, by ID. */
      const trees = new Map<string, Map<string, RunNode>>();

      // A Worker has no database while it loads, so the first use does this.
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
        yield* sql`DELETE FROM ${table}
          WHERE ${sql("rootId")} < ${idAt(now - keepFor)}`;
        yield* Ref.set(checkAt, now + Math.min(CHECK_EVERY, keepFor));
      });

      const write = (runs: ReadonlyArray<RunNode>) =>
        Effect.forEach(
          Array.chunksOf(runs, ROWS),
          (rows) => sql`INSERT INTO ${table} ${sql.insert(rows)}
            ON CONFLICT (${sql("rootId")}, ${sql("runId")}) DO UPDATE SET
              ${sql("status")} = excluded.${sql("status")},
              ${sql("reason")} = excluded.${sql("reason")}`,
          { discard: true },
        );

      const save = ({ ability, rootId, command }: RunChange) =>
        Effect.gen(function* () {
          // Other runs can change `trees` only while this one waits.
          const now = yield* DateTime.now;
          const isRoot = command.runId === String(rootId);
          const tree = trees.get(rootId) ?? new Map<string, RunNode>();
          if (!isRoot && !trees.has(rootId)) {
            return yield* warnNotRecorded(ability, "Its root run has ended");
          }
          const next = Run.predict(tree.get(command.runId) ?? null, command, {
            now,
          });
          if (next._tag !== "Accepted" || next.state === null) {
            return;
          }
          if (isRoot) {
            // It goes last: if a write stops halfway, the root run has not ended.
            tree.delete(command.runId);
          }
          tree.set(command.runId, next.state);
          if (!isRoot) {
            return;
          }
          if (next.state.status === "running") {
            trees.set(rootId, tree);
          } else {
            trees.delete(rootId);
          }
          yield* prepare.pipe(
            Effect.andThen(write([...tree.values()])),
            // Nothing else can stop the record of a run, but this limit can.
            Effect.interruptible,
            Effect.timeout(PATIENCE),
            Effect.orDie,
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) => warnNotRecorded(ability, Cause.squash(cause)),
            ),
          );
        });

      const latest = (ability: string) =>
        prepare.pipe(
          Effect.andThen(
            sql`SELECT * FROM ${table} WHERE ${sql("rootId")} IN (
              SELECT DISTINCT ${sql("rootId")} FROM ${table}
              WHERE ${sql("ability")} = ${ability}
              ORDER BY ${sql("rootId")} DESC LIMIT ${sql.literal(String(HISTORY_LIMIT))}
            ) ORDER BY ${sql("rootId")}, ${sql("runId")}`,
          ),
          Effect.flatMap(decodeRuns),
          Effect.map((runs) =>
            [...Map.groupBy(runs, ({ rootId }) => rootId)].map(
              ([rootId, steps]) => ({ rootId, steps }),
            ),
          ),
        );

      return RunLog.of({
        record: recordWith(random, save),
        recent: (ability) => readHistory(ability, latest(ability)),
      });
    }),
  ).pipe(Layer.provide(SecureRandom.layerWebCrypto));
