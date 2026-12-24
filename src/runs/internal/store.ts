import type { Database } from "bun:sqlite";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import {
  type DatabaseFailed,
  type LocalDatabase,
  localDatabase,
  memoryDatabase,
} from "../../storage/index.ts";
import { type RootRun, type RootRunId, RunNode } from "../schemas.ts";
import { type FailRun, Run, type StartRun, type SucceedRun } from "./run.ts";

/** How many root runs the history of an ability shows. */
const HISTORY_LIMIT = 5;

/** The process of a run that is `running` for longer was probably killed. */
const LONGEST_RUN = { days: 1 };

// A row is the state of one run. Two B-trees, so a write changes two pages: a
// tree of runs is in one place, and the index finds the trees of an ability.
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
`;

const SELECT = "SELECT * FROM runs WHERE rootId = ? AND runId = ?";
const SAVE = `
  INSERT INTO runs
    (rootId, runId, parentId, ability, startedAt, status, reason) VALUES
    ($rootId, $runId, $parentId, $ability, $startedAt, $status, $reason)
  ON CONFLICT DO UPDATE SET status = excluded.status, reason = excluded.reason`;
// IDs sort by the time that a run started.
const LATEST = `
  SELECT * FROM runs WHERE rootId IN (
    SELECT DISTINCT rootId FROM runs WHERE ability = ?
    ORDER BY rootId DESC LIMIT ${String(HISTORY_LIMIT)}
  ) ORDER BY rootId, runId`;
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

/** A command for one run, and the root run that it belongs to. */
export interface Change {
  readonly rootId: RootRunId;
  readonly command: StartRun | SucceedRun | FailRun;
}

interface RunStoreContract {
  /**
   * Decide each change on the stored state of its run, and keep the results
   * together. `take` is called when no other process can write.
   */
  readonly apply: (
    take: () => ReadonlyArray<Change>,
  ) => Effect.Effect<void, DatabaseFailed>;
  /** The latest root runs that ran `ability`, oldest first. */
  readonly latest: (
    ability: string,
  ) => Effect.Effect<ReadonlyArray<RootRun>, DatabaseFailed>;
}

/**
 * Forget the oldest root runs, as many as there are changes, but none that has a
 * change. One that still runs goes only if there is nothing else. This steps from
 * root to root, so the steps of a large run do not make it slow.
 */
const forgetOldest = (
  db: Database,
  changes: ReadonlyArray<Change>,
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
};

const storedRun = Schema.decodeUnknownOption(RunNode);
const storedRuns = Schema.decodeUnknownEffect(Schema.Array(RunNode));

const runsIn =
  (maxBytes: number) =>
  (use: LocalDatabase): RunStoreContract => ({
    apply: Effect.fnUntraced(function* (take) {
      const now = yield* DateTime.now;
      yield* use((db) => {
        const changeAll = db.transaction(() => {
          const changes = take();
          for (const { rootId, command } of changes) {
            const run = storedRun(db.query(SELECT).get(rootId, command.runId));
            const next = Run.predict(Option.getOrNull(run), command, { now });
            // The end of a run is refused if its start was lost.
            if (next._tag === "Accepted" && next.state !== null) {
              db.query(SAVE).run(next.state);
            }
          }
          // The space that this frees is used again, so the file stops growing.
          const used = db.query<{ bytes: number }, []>(USED).get();
          if (used !== null && used.bytes > maxBytes) {
            const since = now.pipe(DateTime.subtract(LONGEST_RUN));
            forgetOldest(db, changes, DateTime.formatIso(since));
          }
        });
        changeAll.immediate();
      });
    }),
    latest: (ability) =>
      use((db) => db.query(LATEST).all(ability)).pipe(
        Effect.flatMap((rows) => storedRuns(rows).pipe(Effect.orDie)),
        Effect.map((runs) =>
          [...Map.groupBy(runs, ({ rootId }) => rootId)].map(
            ([rootId, steps]) => ({ rootId, steps }),
          ),
        ),
      ),
  });

/** Keeps the state of each run. It forgets the oldest ones if it is full. */
export class RunStore extends Context.Service<RunStore, RunStoreContract>()(
  "suco/runs/RunStore",
) {
  /** In a file that other processes can use at the same time. */
  static readonly layer = (directory: string, maxBytes: number) =>
    Layer.effect(
      RunStore,
      localDatabase({ directory, name: "history", schema: SCHEMA }).pipe(
        Effect.map(runsIn(maxBytes)),
      ),
    );

  /** Until the process exits. */
  static readonly layerMemory = (maxBytes: number) =>
    Layer.effect(
      RunStore,
      memoryDatabase(SCHEMA).pipe(Effect.map(runsIn(maxBytes))),
    );
}
