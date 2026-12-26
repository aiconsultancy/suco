import type { Database } from "bun:sqlite";
import { DateTime, Effect, Layer, Schema } from "effect";
import {
  filtersOf,
  HISTORY_LIMIT,
  rootRunsOf,
  type RunQuery,
  StoredRun,
} from "suco/runs";
import { type LocalDatabase, localDatabase, memoryDatabase } from "./files.ts";
import { RunStore, type RunStoreContract } from "./store.ts";

/** The process of a run that is `running` for longer was probably killed. */
const LONGEST_RUN = { days: 1 };

// A row is the state of one run. There are two B-trees, so a write changes two pages: the table
// keeps the runs of one root run together, and the index finds the root runs of an ability.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS runs (
    rootId TEXT NOT NULL,
    runId TEXT NOT NULL,
    parentId TEXT,
    ability TEXT NOT NULL,
    startedAt TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT,
    PRIMARY KEY (rootId, runId)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS runs_of_ability ON runs (ability, rootId);
  CREATE TABLE IF NOT EXISTS callers (
    rootId TEXT PRIMARY KEY,
    session TEXT,
    trace TEXT
  ) WITHOUT ROWID;
`;

// A run starts once and ends once. Suco ignores an end without a start.
const START = `
  INSERT INTO runs
    (rootId, runId, parentId, ability, startedAt, status, reason) VALUES
    ($rootId, $runId, $parentId, $ability, $startedAt, $status, $reason)
  ON CONFLICT DO NOTHING`;
const START_CALLER = `
  INSERT INTO callers (rootId, session, trace) VALUES ($rootId, $session, $trace)
  ON CONFLICT DO NOTHING`;
const END = `
  UPDATE runs SET status = $status, reason = $reason
  WHERE rootId = $rootId AND runId = $runId AND status = 'running'`;
// IDs sort by the time that a run started.
const latestWith = (query: RunQuery) => {
  const wanted = filtersOf(query).map(({ column }) => `${column} = $${column}`);
  return `
  SELECT runs.*, session, trace FROM runs LEFT JOIN callers USING (rootId)
  WHERE rootId IN (
    SELECT DISTINCT rootId FROM runs LEFT JOIN callers USING (rootId)
    WHERE ${["TRUE", ...wanted].join(" AND ")}
    ORDER BY rootId DESC LIMIT $limit
  ) ORDER BY rootId, runId`;
};
const USED = `
  SELECT (page_count - freelist_count) * page_size AS bytes
  FROM pragma_page_count, pragma_freelist_count, pragma_page_size`;
const NEXT_ROOT = `
  SELECT rootId, EXISTS (
    SELECT * FROM runs AS root
    WHERE root.rootId = runs.rootId AND root.runId = runs.rootId
      AND root.status = 'running' AND root.startedAt > $since
  ) AS running
  FROM runs WHERE rootId > $after ORDER BY rootId LIMIT 1`;
const FORGET = "DELETE FROM runs WHERE rootId = ?";
// Suco 0.4 deletes a run in the same file, but not who called it.
const FORGET_CALLERS = `
  DELETE FROM callers WHERE rootId < (SELECT min(rootId) FROM runs)`;

/**
 * Forget as many of the oldest root runs as there are changes, but none that has a change. A root
 * run that has not ended goes only if there is nothing else. This goes from root run to root run,
 * so one with many steps does not make it slow.
 */
const forgetOldest = (
  db: Database,
  changes: ReadonlyArray<StoredRun>,
  since: string,
) => {
  const changed = new Set<string>(changes.map(({ rootId }) => rootId));
  const nextAfter = (after: string) =>
    db
      .query<
        { rootId: string; running: number },
        [{ after: string; since: string }]
      >(NEXT_ROOT)
      .get({ after, since });
  const ended: Array<string> = [];
  const running: Array<string> = [];
  let root = nextAfter("");
  while (root !== null && ended.length < changes.length) {
    if (!changed.has(root.rootId)) {
      (root.running === 1 ? running : ended).push(root.rootId);
    }
    root = nextAfter(root.rootId);
  }
  const forgotten = ended.length > 0 ? ended : running.slice(0, changes.length);
  for (const rootId of forgotten) {
    db.query(FORGET).run(rootId);
  }
  db.query(FORGET_CALLERS).run();
};

const storedRuns = Schema.decodeUnknownEffect(Schema.Array(StoredRun));

const runsIn =
  (maxBytes: number) =>
  (use: LocalDatabase): RunStoreContract => ({
    apply: Effect.fnUntraced(function* (take) {
      const now = yield* DateTime.now;
      yield* use((db) => {
        const changeAll = db.transaction(() => {
          const changes = take();
          for (const run of changes) {
            const { session, trace, ...started } = run;
            const { rootId, runId, status, reason } = started;
            if (status === "running") {
              db.query(START).run(started);
              if ((session ?? trace) !== null) {
                db.query(START_CALLER).run({ rootId, session, trace });
              }
            } else {
              db.query(END).run({ rootId, runId, status, reason });
            }
          }
          // SQLite uses the free space again, so the file stops growing.
          const used = db.query<{ bytes: number }, []>(USED).get();
          if (used !== null && used.bytes > maxBytes) {
            const since = now.pipe(DateTime.subtract(LONGEST_RUN));
            forgetOldest(db, changes, DateTime.formatIso(since));
          }
        });
        changeAll.immediate();
      });
    }),
    latest: (query) =>
      use((db) =>
        db
          .query(latestWith(query))
          .all({ ...query, limit: query.limit ?? HISTORY_LIMIT }),
      ).pipe(
        Effect.flatMap((rows) => storedRuns(rows).pipe(Effect.orDie)),
        Effect.map(rootRunsOf),
      ),
  });

export const localRunsLayer = (directory: string, maxBytes: number) =>
  Layer.effect(
    RunStore,
    localDatabase({ directory, name: "history", schema: SCHEMA }).pipe(
      Effect.map(runsIn(maxBytes)),
    ),
  );

export const memoryRunsLayer = (maxBytes: number) =>
  Layer.effect(
    RunStore,
    memoryDatabase(SCHEMA).pipe(Effect.map(runsIn(maxBytes))),
  );
