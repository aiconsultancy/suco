import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Option,
  type Path,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { RecordedAbility, RootRunId, RunId, RunLog } from "suco/runs";
import { StartRun } from "../../core/src/runs/internal/run.ts";
import { DatabaseFailed } from "../src/errors.ts";
import { openDatabase } from "../src/internal/database.ts";
import { localValues } from "../src/internal/files.ts";
import { recorderLayer } from "../src/internal/recorder.ts";
import { localRunsLayer } from "../src/internal/runs.ts";
import { type Change, RunStore } from "../src/internal/store.ts";
import { historyIn, recordInProcess } from "./fixtures/history.ts";

const inDirectory = <A, E>(
  body: (
    directory: string,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return yield* body(yield* fs.makeTempDirectoryScoped());
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
  );

test(
  "processes that run at the same time share one history",
  () =>
    inDirectory((directory) =>
      Effect.gen(function* () {
        const names = ["a", "b", "c", "d"];
        const processes = names.map((name) => recordInProcess(directory, name));
        for (const { exited, stderr } of processes) {
          expect(yield* Effect.promise(() => new Response(stderr).text())).toBe(
            "",
          );
          expect(yield* Effect.promise(() => exited)).toBe(0);
        }

        const log = yield* RunLog;
        for (const name of names) {
          const runs = yield* log.recent(name);
          expect(runs).toHaveLength(5);
          for (const { steps } of runs) {
            expect(steps).toMatchObject([
              { ability: name, status: "succeeded" },
              { ability: "shared", status: "succeeded" },
            ]);
          }
        }
        expect(yield* log.recent("shared")).toHaveLength(5);
      }).pipe(Effect.provide(historyIn(directory))),
    ),
  30_000,
);

test("work goes on when its run cannot be recorded, and a log says so", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const messages: Array<string> = [];
      const logger = Logger.make(({ message }) => {
        messages.push(String(message));
      });
      yield* Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("before", Effect.void);
        expect(yield* log.recent("before")).toHaveLength(1);
        const other = new Database(`${directory}/history.sqlite`);
        other.exec("DROP TABLE runs");
        other.close();
        expect(yield* log.record("after", Effect.succeed("done"))).toBe("done");
        expect(yield* log.recent("before").pipe(Effect.flip)).toMatchObject({
          _tag: "RunHistoryUnavailable",
        });
      }).pipe(
        Effect.provide(
          historyIn(directory).pipe(Layer.provide(Logger.layer([logger]))),
        ),
      );
      expect(messages.join("\n")).toContain("A run of after is not recorded");
    }),
  ));

test("a locked history does not delay work, or stop other work", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const elapsed = yield* Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("before", Effect.void);
        yield* log.recent("before");
        const other = new Database(`${directory}/history.sqlite`);
        other.exec("BEGIN IMMEDIATE");
        const run = log.record("during", Effect.sleep("20 millis"));
        const [time] = yield* run.pipe(Effect.replicateEffect(5), Effect.timed);
        other.exec("ROLLBACK");
        other.close();
        expect(yield* log.recent("during")).toHaveLength(5);
        return Duration.toMillis(time);
      }).pipe(Effect.provide(historyIn(directory)));
      expect(elapsed).toBeLessThan(800);

      const { mode } = yield* FileSystem.FileSystem.use((fs) =>
        fs.stat(`${directory}/history.sqlite`),
      );
      expect(mode & 0o777).toBe(0o600);
    }),
  ));

test(
  "a history that is locked for long says so, and then recovers",
  () =>
    inDirectory((directory) =>
      Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("work", Effect.void);
        expect(yield* log.recent("work")).toHaveLength(1);
        const other = new Database(`${directory}/history.sqlite`);
        other.exec("BEGIN IMMEDIATE");
        yield* log.record("work", Effect.void).pipe(Effect.replicateEffect(9));
        expect(yield* log.recent("work").pipe(Effect.flip)).toMatchObject({
          _tag: "RunHistoryUnavailable",
        });
        other.exec("ROLLBACK");
        other.close();
        yield* log.record("later", Effect.void);
        expect(yield* log.recent("later")).toHaveLength(1);
        expect(yield* log.recent("work")).toHaveLength(5);
      }).pipe(
        Effect.provide(
          historyIn(directory).pipe(Layer.provide(Logger.layer([]))),
        ),
      ),
    ),
  15_000,
);

test(
  "a run is visible before it ends, and stays visible if its process is killed",
  () =>
    inDirectory((directory) =>
      Effect.gen(function* () {
        const log = yield* RunLog;
        const other = yield* Effect.acquireRelease(
          Effect.sync(() => recordInProcess(directory, "endless", 0)),
          (child) => Effect.sync(() => child.kill("SIGKILL")),
        );
        yield* Effect.promise(() => other.stdout.getReader().read());
        const shown = log
          .recent("endless")
          .pipe(
            Effect.repeat({ until: (runs) => runs.length > 0 }),
            Effect.timeout("2 seconds"),
          );
        const running = [{ steps: [{ status: "running", reason: null }] }];
        expect(yield* shown).toMatchObject(running);
        other.kill("SIGKILL");
        yield* Effect.promise(() => other.exited);
        expect(yield* shown).toMatchObject(running);
      }).pipe(Effect.scoped, Effect.provide(historyIn(directory))),
    ),
  15_000,
);

/** How many bytes SQLite writes for some work. Nothing else can use the file. */
const writtenFor = Effect.fnUntraced(function* <A, E, R>(
  directory: string,
  work: Effect.Effect<A, E, R>,
) {
  const file = `${directory}/history.sqlite`;
  const reader = new Database(file);
  reader.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
  // While something reads an old state, SQLite only adds to its log.
  reader.exec("BEGIN; SELECT count(*) FROM runs");
  yield* work;
  const { size } = Bun.file(`${file}-wal`);
  reader.close();
  return size;
});

test("what is written for a run does not grow with the number of runs or steps", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const log = yield* RunLog;
      const run = log.record("work", Effect.void);
      // A read waits for the writes, so each of these is written by itself.
      const sample = writtenFor(
        directory,
        run.pipe(
          Effect.andThen(log.recent("nothing")),
          Effect.replicateEffect(20),
        ),
      );
      const sampleAfterMany = run.pipe(
        Effect.replicateEffect(3_000),
        Effect.andThen(log.recent("nothing")),
        Effect.andThen(sample),
      );
      yield* log.record("rare", Effect.void);
      const first = yield* sample;
      expect(first).toBeGreaterThan(0);
      expect(yield* sampleAfterMany).toBeLessThan(2 * first);
      expect(yield* log.recent("rare")).toHaveLength(1);
      expect(yield* log.record("wide", sampleAfterMany)).toBeLessThan(
        2 * first,
      );
    }).pipe(Effect.provide(historyIn(directory))),
  ));

test("a full history forgets its oldest runs, and leaves other files alone", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // An older Suco kept its history in files with a number.
      const old = `${directory}/history-1.sqlite`;
      yield* fs.writeFileString(old, "not ours");
      const maxBytes = 100_000;
      const sizes = yield* Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("first", Effect.void);
        const fill = log
          .record("work", log.record("step", Effect.void))
          .pipe(
            Effect.replicateEffect(1_000),
            Effect.andThen(log.recent("work")),
          );
        const file = new Database(`${directory}/history.sqlite`);
        return yield* Effect.forEach([1, 2, 3], () =>
          Effect.gen(function* () {
            const runs = yield* fill;
            expect(runs.map(({ steps }) => steps.length)).toEqual([
              2, 2, 2, 2, 2,
            ]);
            expect(yield* log.recent("first")).toEqual([]);
            file.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
            return Bun.file(`${directory}/history.sqlite`).size;
          }),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              file.close();
            }),
          ),
        );
      }).pipe(Effect.provide(historyIn(directory, maxBytes)));
      expect(Math.max(...sizes)).toBeLessThan(2 * maxBytes);
      expect(yield* fs.readFileString(old)).toBe("not ours");
      const names = (yield* fs.readDirectory(directory)).toSorted();
      const expected = ["history-1.sqlite", "history.sqlite"];
      // Apple's SQLite can retain the WAL and shared memory after close.
      if (
        process.platform === "darwin" &&
        names.includes("history.sqlite-wal")
      ) {
        expected.push("history.sqlite-shm", "history.sqlite-wal");
      }
      expect(names).toEqual(expected);
    }),
  ));

/** Runs of `work` that are more than `historyIn(directory, 100_000)` can keep. */
const manyRuns = Effect.gen(function* () {
  const log = yield* RunLog;
  yield* Effect.replicateEffect(log.record("work", Effect.void), 1_500);
  return yield* log.recent("work");
});

test("a full history keeps a run that still runs, and its end", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const log = yield* RunLog;
      const end = yield* Deferred.make<void>();
      const long = yield* log
        .record("long", Deferred.await(end))
        .pipe(Effect.forkChild({ startImmediately: true }));
      expect(yield* manyRuns).toHaveLength(5);
      expect(yield* log.recent("long")).toMatchObject([
        { steps: [{ status: "running" }] },
      ]);
      yield* Deferred.succeed(end, undefined);
      yield* Fiber.join(long);
      expect(yield* log.recent("long")).toMatchObject([
        { steps: [{ status: "succeeded" }] },
      ]);
    }).pipe(Effect.provide(historyIn(directory, 100_000))),
  ));

test("a run that is larger than the whole history is complete", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const log = yield* RunLog;
      yield* log.record("small", Effect.void);
      const step = log.record("step", Effect.void);
      yield* log.record("wide", Effect.replicateEffect(step, 1_500));
      const [wide] = yield* log.recent("wide");
      expect(wide?.steps).toHaveLength(1_501);
      expect(wide?.steps[0]).toMatchObject({ status: "succeeded" });
      expect(yield* log.recent("small")).toEqual([]);
    }).pipe(Effect.provide(historyIn(directory, 100_000))),
  ));

test("a history without space still shows the last run", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const log = yield* RunLog;
      for (const name of ["one", "two"]) {
        yield* log.record(name, Effect.void);
        expect(yield* log.recent(name)).toHaveLength(1);
      }
      expect(yield* log.recent("one")).toEqual([]);
    }).pipe(Effect.provide(historyIn(directory, 1))),
  ));

test("runs that never end do not fill the history", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const store = yield* RunStore;
      const random = yield* SecureRandom.SecureRandom;
      const start = Effect.fnUntraced(function* (
        ability: string,
        startedAt: DateTime.Utc,
      ) {
        const id = yield* random.uuidV7();
        const rootId = RootRunId.make(id);
        const command = StartRun.make({
          runId: RunId.make(id),
          rootId,
          parentId: null,
          ability: RecordedAbility.make(ability),
          startedAt: DateTime.formatIso(startedAt),
        });
        yield* store.apply(() => [{ rootId, command }]);
      });
      const now = yield* DateTime.now;
      yield* start("killed", DateTime.subtract(now, { days: 2 }));
      yield* start("new", now);
      const others = historyIn(directory, 100_000);
      expect(yield* manyRuns.pipe(Effect.provide(others))).toHaveLength(5);
      expect(yield* store.latest("killed")).toEqual([]);
      expect(yield* store.latest("new")).toHaveLength(1);

      // Now only these are left, so the first ones must go.
      yield* start("endless", now).pipe(Effect.replicateEffect(2_000));
      expect(yield* store.latest("endless")).toHaveLength(5);
      expect(yield* store.latest("new")).toEqual([]);
      const file = Bun.file(`${directory}/history.sqlite`);
      expect(file.size).toBeLessThan(200_000);
    }).pipe(
      Effect.provide([
        localRunsLayer(directory, 100_000),
        SecureRandom.layerWebCrypto,
      ]),
    ),
  ));

test("a failure loses only the changes that it was about", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const kept: Array<string> = [];
      const taken = yield* Deferred.make<void>();
      const fail = yield* Deferred.make<void>();
      const store = Layer.succeed(RunStore, {
        apply: Effect.fnUntraced(function* (take: () => ReadonlyArray<Change>) {
          const changes = take();
          if (!(yield* Deferred.isDone(fail))) {
            yield* Deferred.succeed(taken, undefined);
            yield* Deferred.await(fail);
            return yield* DatabaseFailed.make({ reason: "", locked: false });
          }
          kept.push(...changes.map(({ command }) => command._tag));
        }),
        latest: () => Effect.succeed([]),
      });
      yield* Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("lost", Effect.void);
        yield* Deferred.await(taken);
        yield* log.record("kept", Effect.void);
        yield* Deferred.succeed(fail, undefined);
        yield* log.recent("kept");
      }).pipe(
        Effect.provide(
          recorderLayer.pipe(
            Layer.provide([store, SecureRandom.layerWebCrypto]),
          ),
        ),
      );
      expect(kept).toEqual(["StartRun", "SucceedRun"]);
    }).pipe(Effect.provide(Logger.layer([]))),
  ));

test("a process waits one second for a locked history before it exits", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const messages: Array<string> = [];
      const logger = Logger.make(({ message }) => {
        messages.push(String(message));
      });
      const other = yield* Effect.acquireRelease(
        RunLog.pipe(
          Effect.provide(historyIn(directory)),
          Effect.map(() => new Database(`${directory}/history.sqlite`)),
        ),
        (database) =>
          Effect.sync(() => {
            database.close();
          }),
      );
      other.exec("BEGIN IMMEDIATE");
      const [time] = yield* RunLog.pipe(
        Effect.flatMap((log) => log.record("work", Effect.void)),
        Effect.andThen(Effect.yieldNow),
        Effect.provide(
          historyIn(directory).pipe(Layer.provideMerge(Logger.layer([logger]))),
        ),
        Effect.timed,
      );
      expect(messages).toEqual(["2 history writes are lost"]);
      expect(Duration.toMillis(time)).toBeGreaterThan(900);
      expect(Duration.toMillis(time)).toBeLessThan(1_600);
    }).pipe(Effect.scoped),
  ));

test("a process finishes its history before it exits", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("last", Effect.void);
      }).pipe(Effect.provide(historyIn(directory)));

      const file = new Database(`${directory}/history.sqlite`);
      expect(file.query("SELECT ability, status FROM runs").all()).toEqual([
        { ability: "last", status: "succeeded" },
      ]);
      file.close();
    }),
  ));

test(
  "a process that still writes its history stops if the user asks again",
  () =>
    inDirectory((directory) =>
      Effect.gen(function* () {
        yield* RunLog.pipe(Effect.provide(historyIn(directory)));
        const file = new Database(`${directory}/history.sqlite`);
        file.exec("BEGIN IMMEDIATE");
        const process = recordInProcess(directory, "many", 2_000);
        yield* Effect.promise(() => process.stdout.getReader().read());
        // All of it still waits. To write it now takes more than ten seconds.
        file.exec(`CREATE TRIGGER slow AFTER INSERT ON runs BEGIN
          SELECT count(*) FROM (
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30000)
            SELECT i FROM n
          );
        END; COMMIT`);
        file.close();
        // The first can still stop the work, and not yet the writes.
        const askAgain = Effect.sync(() => {
          process.kill("SIGINT");
        }).pipe(Effect.andThen(Effect.sleep("200 millis")), Effect.forever);
        yield* Effect.promise(() => process.exited).pipe(
          Effect.raceFirst(askAgain),
          Effect.timeout("5 seconds"),
        );
        expect(
          yield* Effect.promise(() => new Response(process.stderr).text()),
        ).toContain("history writes are lost");
      }),
    ),
  20_000,
);

test("a run that is lost because too many wait gives a warning", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const lost = new Set<string>();
      const logger = Logger.make(({ message, logLevel }) => {
        if (logLevel === "Warn") {
          lost.add(String(message));
        }
      });
      yield* Effect.gen(function* () {
        const log = yield* RunLog;
        const other = yield* Effect.acquireRelease(
          Effect.sync(() => new Database(`${directory}/history.sqlite`)),
          (database) =>
            Effect.sync(() => {
              database.close();
            }),
        );
        other.exec("BEGIN IMMEDIATE");
        yield* log
          .record("early", Effect.void)
          .pipe(Effect.replicateEffect(5_000));
        expect(lost).toEqual(new Set());
        yield* Effect.replicateEffect(log.record("late", Effect.void), 2);
        expect(lost).toEqual(new Set(["A run of late is not recorded"]));
      }).pipe(
        Effect.provide(
          historyIn(directory).pipe(Layer.provideMerge(Logger.layer([logger]))),
        ),
      );
    }).pipe(Effect.scoped),
  ));

test("work that waits for another process does not stop other work", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const file = `${directory}/data.sqlite`;
      const use = yield* openDatabase(file, "CREATE TABLE data (value)");
      const add = use((db) => db.run("INSERT INTO data VALUES (1)"));
      const count = use((db) => db.query("SELECT * FROM data").all().length);
      yield* add;
      const other = new Database(file);
      other.exec("BEGIN IMMEDIATE");
      const write = yield* Effect.forkChild(add, { startImmediately: true });
      expect(yield* count).toBe(1);
      expect(write.pollUnsafe()).toBeUndefined();
      other.exec("COMMIT");
      other.close();
      yield* Fiber.join(write);
      expect(yield* count).toBe(2);
    }).pipe(Effect.scoped),
  ));

test("a file that another process is creating is not a failure", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const failure = yield* openDatabase(
        `${directory}/no/data.sqlite`,
        "",
      ).pipe(Effect.flip);
      expect(failure).toMatchObject({ _tag: "DatabaseFailed", locked: false });
      const file = `${directory}/data.sqlite`;
      const creator = new Database(file);
      creator.exec("BEGIN EXCLUSIVE");
      const opening = yield* Effect.forkChild(openDatabase(file, ""), {
        startImmediately: true,
      });
      yield* Effect.sleep("30 millis");
      expect(opening.pollUnsafe()).toBeUndefined();
      creator.exec("COMMIT");
      creator.close();
      yield* Fiber.join(opening);
    }).pipe(Effect.scoped),
  ));

test("a change that fails keeps the old value, and frees the file", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const { read, modify } = localValues({
        directory,
        name: "data",
        group: "mine",
        unavailable: (reason) => reason,
      });
      const set = (value: number) =>
        modify("a", () => Effect.succeed(["set", Option.some(value)] as const));
      expect(yield* set(1)).toBe("set");
      const failed = modify("a", () => Effect.fail("undo"));
      expect(yield* Effect.exit(failed)).toEqual(Exit.fail("undo"));
      expect(yield* read("a")).toEqual(Option.some(1));
      expect(yield* set(2)).toBe("set");
      expect(yield* read("a")).toEqual(Option.some(2));
    }),
  ));

test("a change can be interrupted while it waits, and while it has the file", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const { read, modify } = localValues({
        directory,
        name: "data",
        group: "mine",
        unavailable: (reason) => reason,
      });
      const set = (value: number) =>
        modify("a", () => Effect.succeed(["set", Option.some(value)] as const));
      yield* set(1);
      const other = new Database(`${directory}/data.sqlite`);
      other.exec("BEGIN IMMEDIATE");
      const waits = yield* Effect.forkChild(set(2), { startImmediately: true });
      yield* Effect.sleep("50 millis");
      expect(waits.pollUnsafe()).toBeUndefined();
      const [time] = yield* Fiber.interrupt(waits).pipe(Effect.timed);
      expect(Duration.toMillis(time)).toBeLessThan(500);
      other.exec("COMMIT");

      const inside = yield* Deferred.make<undefined>();
      const slow = yield* modify("a", () =>
        inside.pipe(Deferred.succeed(undefined), Effect.andThen(Effect.never)),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(inside);
      expect(() => other.exec("BEGIN IMMEDIATE")).toThrow("locked");
      yield* Fiber.interrupt(slow);
      other.exec("BEGIN IMMEDIATE; COMMIT");
      other.close();
      expect(yield* read("a")).toEqual(Option.some(1));
    }),
  ));
