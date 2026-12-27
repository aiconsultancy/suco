import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Option,
  type Path,
} from "effect";
import { SecureRandom } from "effect/crypto";
import {
  CurrentCaller,
  RecordedAbility,
  RootRunId,
  RunId,
  RunLog,
  RunNode,
  type RunQuery,
  type StoredRun,
} from "suco/runs";
import { AbilityStates } from "suco/state";
import { DatabaseFailed } from "../src/errors.ts";
import { openDatabase } from "../src/internal/database.ts";
import { recorderLayer } from "../src/internal/recorder.ts";
import { localRunsLayer } from "../src/internal/runs.ts";
import { localStatesLayer } from "../src/internal/states.ts";
import { RunStore } from "../src/internal/store.ts";
import { historyIn, recordInProcess } from "./fixtures/history.ts";

const inDir = <A, E>(
  body: (dir: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.runPromise(
    FileSystem.FileSystem.pipe(
      Effect.flatMap((fs) => fs.makeTempDirectoryScoped()),
      Effect.flatMap(body),
      Effect.scoped,
      Effect.provide(BunServices.layer),
    ),
  );

const manyRuns = RunLog.pipe(
  Effect.flatMap((log) =>
    Effect.replicateEffect(log.record("work", Effect.void), 1_500).pipe(
      Effect.andThen(log.recent({ ability: "work" })),
    ),
  ),
);

test(
  "broken, locked, or overflowing history never blocks or fails abilities and sets 0600 mode",
  () =>
    inDir((dir) =>
      Effect.gen(function* () {
        const warns: Array<string> = [];
        const logger = Logger.make(({ message, logLevel }) => {
          if (logLevel === "Warn") {
            warns.push(String(message));
          }
        });
        const file = `${dir}/history.sqlite`;

        // Dropped table: ability succeeds, read fails cleanly, warning logged, mode is 0600.
        yield* Effect.gen(function* () {
          const log = yield* RunLog;
          yield* log.record("before", Effect.void);
          expect(yield* log.recent({ ability: "before" })).toHaveLength(1);
          const db = new Database(file);
          db.exec("DROP TABLE runs");
          db.close();
          expect(yield* log.record("after", Effect.succeed("done"))).toBe(
            "done",
          );
          expect(
            (yield* Effect.flip(log.recent({ ability: "before" })))._tag,
          ).toBe("RunHistoryUnavailable");
        }).pipe(
          Effect.provide(
            historyIn(dir).pipe(Layer.provide(Logger.layer([logger]))),
          ),
        );
        expect(warns.join("\n")).toContain("A run of after is not recorded");
        const { mode } = yield* FileSystem.FileSystem.use((fs) =>
          fs.stat(file),
        );
        expect(mode & 0o777).toBe(0o600);

        // Lock does not delay abilities, long lock fails recent() and recovers, >10k warns.
        const dir2 = `${dir}/locked`;
        const file2 = `${dir2}/history.sqlite`;
        yield* Effect.gen(function* () {
          const log = yield* RunLog;
          yield* log.record("work", Effect.void);
          expect(yield* log.recent({ ability: "work" })).toHaveLength(1);
          const lock = new Database(file2);
          lock.exec("BEGIN IMMEDIATE");
          const [time] = yield* log
            .record("during", Effect.sleep("20 millis"))
            .pipe(Effect.replicateEffect(5), Effect.timed);
          expect(Duration.toMillis(time)).toBeLessThan(800);
          yield* log
            .record("work", Effect.void)
            .pipe(Effect.replicateEffect(9));
          expect(
            (yield* Effect.flip(log.recent({ ability: "work" })))._tag,
          ).toBe("RunHistoryUnavailable");
          lock.exec("ROLLBACK");
          lock.close();
          yield* log.record("later", Effect.void);
          expect(yield* log.recent({ ability: "later" })).toHaveLength(1);
          expect(yield* log.recent({ ability: "work" })).toHaveLength(5);

          const blocker = yield* Effect.acquireRelease(
            Effect.sync(() => new Database(file2)),
            (db) =>
              Effect.sync(() => {
                db.close();
              }),
          );
          blocker.exec("BEGIN IMMEDIATE");
          yield* log
            .record("early", Effect.void)
            .pipe(Effect.replicateEffect(5_000));
          expect(warns.includes("A run of late is not recorded")).toBe(false);
          yield* Effect.replicateEffect(log.record("late", Effect.void), 2);
          expect(warns.includes("A run of late is not recorded")).toBe(true);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            historyIn(dir2).pipe(Layer.provideMerge(Logger.layer([logger]))),
          ),
        );
      }),
    ),
  20_000,
);

test(
  "a running run stays visible after SIGKILL, and WAL writes stay O(1)",
  () =>
    inDir((dir) =>
      Effect.gen(function* () {
        const log = yield* RunLog;
        const other = yield* Effect.acquireRelease(
          Effect.sync(() => recordInProcess(dir, "endless", 0)),
          (child) => Effect.sync(() => child.kill("SIGKILL")),
        );
        yield* Effect.promise(() => other.stdout.getReader().read());
        const shown = log
          .recent({ ability: "endless" })
          .pipe(
            Effect.repeat({ until: (runs) => runs.length > 0 }),
            Effect.timeout("2 seconds"),
          );
        const running = [{ steps: [{ status: "running", reason: null }] }];
        expect(yield* shown).toMatchObject(running);
        other.kill("SIGKILL");
        yield* Effect.promise(() => other.exited);
        expect(yield* shown).toMatchObject(running);

        // Write size does not grow with total run count or step count.
        const writtenFor = <A, E, R>(work: Effect.Effect<A, E, R>) =>
          Effect.gen(function* () {
            const file = `${dir}/history.sqlite`;
            const reader = new Database(file);
            reader.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
            reader.exec("BEGIN; SELECT count(*) FROM runs");
            yield* work;
            const { size } = Bun.file(`${file}-wal`);
            reader.close();
            return size;
          });
        const run = log.record("work", Effect.void);
        const sample = writtenFor(
          run.pipe(
            Effect.andThen(log.recent({ ability: "nothing" })),
            Effect.replicateEffect(20),
          ),
        );
        const afterMany = run.pipe(
          Effect.replicateEffect(3_000),
          Effect.andThen(log.recent({ ability: "nothing" })),
          Effect.andThen(sample),
        );
        yield* log.record("rare", Effect.void);
        const first = yield* sample;
        expect(first).toBeGreaterThan(0);
        expect(yield* afterMany).toBeLessThan(2 * first);
        expect(yield* log.recent({ ability: "rare" })).toHaveLength(1);
        expect(yield* log.record("wide", afterMany)).toBeLessThan(2 * first);
      }).pipe(Effect.scoped, Effect.provide(historyIn(dir))),
    ),
  20_000,
);

test("compaction caps file size, leaves old history-1.sqlite alone, and evicts stale running runs", () =>
  inDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const maxBytes = 100_000;
      const old = `${dir}/history-1.sqlite`;
      yield* fs.writeFileString(old, "not ours");

      yield* Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("first", Effect.void);
        const end = yield* Deferred.make<void>();
        const long = yield* log
          .record("long", Deferred.await(end))
          .pipe(Effect.forkChild({ startImmediately: true }));
        const fill = log
          .record("work", log.record("step", Effect.void))
          .pipe(
            Effect.replicateEffect(1_000),
            Effect.andThen(log.recent({ ability: "work" })),
          );
        const db = new Database(`${dir}/history.sqlite`);
        const sizes = yield* Effect.forEach([1, 2, 3], () =>
          Effect.gen(function* () {
            const runs = yield* fill;
            expect(runs.map((r) => r.steps.length)).toEqual([2, 2, 2, 2, 2]);
            expect(yield* log.recent({ ability: "first" })).toEqual([]);
            db.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
            return Bun.file(`${dir}/history.sqlite`).size;
          }),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              db.close();
            }),
          ),
        );
        expect(Math.max(...sizes)).toBeLessThan(2 * maxBytes);
        expect(yield* log.recent({ ability: "long" })).toMatchObject([
          { steps: [{ status: "running" }] },
        ]);
        yield* Deferred.succeed(end, undefined);
        yield* Fiber.join(long);
        expect(yield* log.recent({ ability: "long" })).toMatchObject([
          { steps: [{ status: "succeeded" }] },
        ]);

        const step = log.record("step", Effect.void);
        yield* log.record("wide", Effect.replicateEffect(step, 1_500));
        const [wide] = yield* log.recent({ ability: "wide" });
        expect(wide?.steps).toHaveLength(1_501);
        expect(wide?.steps[0]).toMatchObject({ status: "succeeded" });
      }).pipe(Effect.provide(historyIn(dir, maxBytes)));

      expect(yield* fs.readFileString(old)).toBe("not ours");
      const names = (yield* fs.readDirectory(dir)).toSorted();
      const expected = ["history-1.sqlite", "history.sqlite"];
      if (
        process.platform === "darwin" &&
        names.includes("history.sqlite-wal")
      ) {
        expected.push("history.sqlite-shm", "history.sqlite-wal");
      }
      expect(names).toEqual(expected);

      // Stale (>1 day) running runs are evicted; 2000 active running runs still stay bounded.
      const staleDir = `${dir}/stale`;
      yield* Effect.gen(function* () {
        const store = yield* RunStore;
        const random = yield* SecureRandom.SecureRandom;
        const start = Effect.fnUntraced(function* (
          ability: string,
          startedAt: DateTime.Utc,
        ) {
          const id = yield* random.uuidV7();
          const run: StoredRun = {
            session: null,
            trace: null,
            runId: RunId.make(id),
            rootId: RootRunId.make(id),
            parentId: null,
            ability: RecordedAbility.make(ability),
            startedAt: DateTime.formatIso(startedAt),
            status: "running",
            reason: null,
          };
          yield* store.apply(() => [run]);
        });
        const now = yield* DateTime.now;
        yield* start("killed", DateTime.subtract(now, { days: 2 }));
        yield* start("new", now);
        expect(
          yield* manyRuns.pipe(Effect.provide(historyIn(staleDir, maxBytes))),
        ).toHaveLength(5);
        expect(yield* store.latest({ ability: "killed" })).toEqual([]);
        expect(yield* store.latest({ ability: "new" })).toHaveLength(1);

        yield* start("endless", now).pipe(Effect.replicateEffect(2_000));
        expect(yield* store.latest({ ability: "endless" })).toHaveLength(5);
        expect(yield* store.latest({ ability: "new" })).toEqual([]);
        expect(Bun.file(`${staleDir}/history.sqlite`).size).toBeLessThan(
          200_000,
        );
      }).pipe(
        Effect.provide([
          localRunsLayer(staleDir, maxBytes),
          SecureRandom.layerWebCrypto,
        ]),
      );
    }),
  ));

test("a history without space still shows the last run", () =>
  inDir((dir) =>
    Effect.gen(function* () {
      const log = yield* RunLog;
      for (const name of ["one", "two"]) {
        yield* log.record(name, Effect.void);
        expect(yield* log.recent({ ability: name })).toHaveLength(1);
      }
      expect(yield* log.recent({ ability: "one" })).toEqual([]);
    }).pipe(Effect.provide(historyIn(dir, 1))),
  ));

test("a file that another process is creating is not a failure", () =>
  inDir((dir) =>
    Effect.gen(function* () {
      const failure = yield* openDatabase(`${dir}/no/data.sqlite`, "").pipe(
        Effect.flip,
      );
      expect(failure).toMatchObject({ _tag: "DatabaseFailed", locked: false });
      const creator = new Database(`${dir}/data.sqlite`);
      creator.exec("BEGIN EXCLUSIVE");
      const opening = yield* Effect.forkChild(
        openDatabase(`${dir}/data.sqlite`, ""),
        { startImmediately: true },
      );
      yield* Effect.sleep("30 millis");
      expect(opening.pollUnsafe()).toBeUndefined();
      creator.exec("COMMIT");
      creator.close();
      yield* Fiber.join(opening);
    }).pipe(Effect.scoped),
  ));

test("a non-lock store failure loses only the batch that failed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const kept: Array<string> = [];
      const taken = yield* Deferred.make<void>();
      const fail = yield* Deferred.make<void>();
      const store = Layer.succeed(RunStore, {
        apply: Effect.fnUntraced(function* (
          take: () => ReadonlyArray<StoredRun>,
        ) {
          const changes = take();
          if (!(yield* Deferred.isDone(fail))) {
            yield* Deferred.succeed(taken, undefined);
            yield* Deferred.await(fail);
            return yield* DatabaseFailed.make({ reason: "", locked: false });
          }
          kept.push(...changes.map(({ status }) => status));
        }),
        latest: () => Effect.succeed([]),
      });
      yield* Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("lost", Effect.void);
        yield* Deferred.await(taken);
        yield* log.record("kept", Effect.void);
        yield* Deferred.succeed(fail, undefined);
        yield* log.recent({ ability: "kept" });
      }).pipe(
        Effect.provide(
          recorderLayer.pipe(
            Layer.provide([
              store,
              SecureRandom.layerWebCrypto,
              Logger.layer([]),
            ]),
          ),
        ),
      );
      expect(kept).toEqual(["running", "succeeded"]);
    }),
  ));

test(
  "exit waits 1s for locked history, stops on second SIGINT, and a change of state has no lock",
  () =>
    inDir((dir) =>
      Effect.gen(function* () {
        const messages: Array<string> = [];
        const logger = Logger.make(({ message }) => {
          messages.push(String(message));
        });
        const other = yield* Effect.acquireRelease(
          RunLog.pipe(
            Effect.provide(historyIn(dir)),
            Effect.map(() => new Database(`${dir}/history.sqlite`)),
          ),
          (db) =>
            Effect.sync(() => {
              db.close();
            }),
        );
        other.exec("BEGIN IMMEDIATE");
        const [time] = yield* RunLog.pipe(
          Effect.flatMap((log) => log.record("work", Effect.void)),
          Effect.andThen(Effect.yieldNow),
          Effect.provide(
            historyIn(dir).pipe(Layer.provideMerge(Logger.layer([logger]))),
          ),
          Effect.timed,
        );
        expect(messages).toEqual(["2 history writes are lost"]);
        expect(Duration.toMillis(time)).toBeGreaterThan(900);
        expect(Duration.toMillis(time)).toBeLessThan(1_600);
        other.exec("ROLLBACK");

        const slowDir = `${dir}/slow`;
        yield* RunLog.pipe(Effect.provide(historyIn(slowDir)));
        const file = new Database(`${slowDir}/history.sqlite`);
        file.exec("BEGIN IMMEDIATE");
        const child = recordInProcess(slowDir, "many", 2_000);
        yield* Effect.promise(() => child.stdout.getReader().read());
        file.exec(`CREATE TRIGGER slow AFTER INSERT ON runs BEGIN
          SELECT count(*) FROM (
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30000)
            SELECT i FROM n
          );
        END; COMMIT`);
        file.close();
        const askAgain = Effect.sync(() => {
          child.kill("SIGINT");
        }).pipe(Effect.andThen(Effect.sleep("200 millis")), Effect.forever);
        yield* Effect.promise(() => child.exited).pipe(
          Effect.raceFirst(askAgain),
          Effect.timeout("5 seconds"),
        );
        expect(
          yield* Effect.promise(() => new Response(child.stderr).text()),
        ).toContain("history writes are lost");

        // A change waits only for a write of another process, and a slow one has no lock.
        const { slot } = yield* AbilityStates.pipe(
          Effect.provide(localStatesLayer(Effect.succeed(dir), dir)),
        );
        const { read, modify } = slot("a", "project");
        const set = (v: number) =>
          modify(() => Effect.succeed(["set", Option.some(v)] as const));
        yield* set(1);
        const holder = new Database(`${dir}/state.sqlite`);
        holder.exec("BEGIN IMMEDIATE");
        const waits = yield* Effect.forkChild(set(2), {
          startImmediately: true,
        });
        yield* Effect.sleep("50 millis");
        expect(waits.pollUnsafe()).toBeUndefined();
        expect(yield* read).toEqual(Option.some(1));
        const [interruptMs] = yield* Fiber.interrupt(waits).pipe(Effect.timed);
        expect(Duration.toMillis(interruptMs)).toBeLessThan(500);
        holder.exec("COMMIT");

        const inside = yield* Deferred.make<undefined>();
        const slow = yield* modify(() =>
          inside.pipe(
            Deferred.succeed(undefined),
            Effect.andThen(Effect.never),
          ),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(inside);
        holder.exec("BEGIN IMMEDIATE; COMMIT");
        yield* Fiber.interrupt(slow);
        holder.close();
        expect(yield* read).toEqual(Option.some(1));
      }).pipe(Effect.scoped),
    ),
  25_000,
);

/** The history of Suco 0.4, which did not know who called. */
const OLD = `
  CREATE TABLE runs (
    rootId TEXT NOT NULL, runId TEXT NOT NULL, parentId TEXT,
    ability TEXT NOT NULL, startedAt TEXT NOT NULL, status TEXT NOT NULL,
    reason TEXT, PRIMARY KEY (rootId, runId)
  ) WITHOUT ROWID;
  INSERT INTO runs VALUES
    ('0', '0', NULL, 'work', '2026-01-01T00:00:00.000Z', 'succeeded', NULL);
`;

test("a session and a name find their runs, also beside an old history", () =>
  inDir((dir) =>
    Effect.gen(function* () {
      const before = new Database(`${dir}/history.sqlite`);
      before.exec(OLD);
      before.close();
      yield* Effect.gen(function* () {
        const log = yield* RunLog;
        const record = (
          ability: string,
          session: string | null,
          trace: string | null,
        ) =>
          log
            .record(ability, log.record("step", Effect.void))
            .pipe(Effect.provideService(CurrentCaller, { session, trace }));
        yield* record("work", "a", "release");
        yield* record("work", "b", "release");
        yield* record("check", "a", null);
        yield* record("check", null, null);
        const found = (query: RunQuery) =>
          log
            .recent(query)
            .pipe(
              Effect.map((runs) =>
                runs.map(({ session, trace, steps }) => [
                  steps.map(({ ability }) => ability).join(" "),
                  session,
                  trace,
                ]),
              ),
            );
        const old = ["work", null, null];
        const first = ["work step", "a", "release"];
        const second = ["work step", "b", "release"];
        const check = ["check step", "a", null];
        const last = ["check step", null, null];
        expect(yield* found({})).toEqual([old, first, second, check, last]);
        expect(yield* found({ limit: 2 })).toEqual([check, last]);
        expect(yield* found({ ability: "work" })).toEqual([old, first, second]);
        expect(yield* found({ session: "a" })).toEqual([first, check]);
        expect(yield* found({ trace: "release" })).toEqual([first, second]);
        expect(
          yield* found({ ability: "step", session: "a", trace: "release" }),
        ).toEqual([first]);
        expect(yield* found({ session: "c" })).toEqual([]);
        const [latest] = yield* log.recent({ session: "a", limit: 1 });
        expect(Object.keys(latest?.steps[0] ?? {})).toEqual(
          Object.keys(RunNode.fields),
        );
      }).pipe(Effect.provide(historyIn(dir)));

      const countIn = (folder: string) =>
        Effect.acquireUseRelease(
          Effect.sync(() => new Database(`${folder}/history.sqlite`)),
          (db) =>
            Effect.sync(() =>
              db
                .query<{ runs: number; callers: number }, []>(
                  "SELECT (SELECT count(*) FROM runs) AS runs, (SELECT count(*) FROM callers) AS callers",
                )
                .get(),
            ),
          (db) =>
            Effect.sync(() => {
              db.close();
            }),
        );
      expect(yield* countIn(dir)).toEqual({ runs: 9, callers: 3 });

      // What Suco forgets, it forgets with who called, also what Suco 0.4 left.
      const small = `${dir}/small`;
      const history = historyIn(small, 100_000);
      yield* RunLog.pipe(Effect.provide(history));
      const other = new Database(`${small}/history.sqlite`);
      other.exec("INSERT INTO callers VALUES ('0', 'left', NULL)");
      other.close();
      yield* manyRuns.pipe(
        Effect.provideService(CurrentCaller, { session: "a", trace: null }),
        Effect.provide(history),
      );
      const { runs = 0, callers } = (yield* countIn(small)) ?? {};
      expect(runs).toBeGreaterThan(0);
      expect(runs).toBeLessThan(1_500);
      expect(callers).toBe(runs);
    }),
  ));
