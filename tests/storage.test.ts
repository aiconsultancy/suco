import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  type ObjectImpl,
  ObjectState,
  type Stub,
} from "@alchemy.run/domain/DurableObjects";
import { BunServices } from "@effect/platform-bun";
import { Callbacks } from "alchemy/Callback";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Queue,
  Ref,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { TestClock } from "effect/testing";
import { RunLog } from "../src/runs/index.ts";
import { localPlatformLayer } from "../src/storage/index.ts";
import { openDatabase } from "../src/storage/internal/database.ts";
import { hostObjects } from "../src/storage/internal/host.ts";
import { historyIn, recordInProcess } from "./fixtures/history.ts";

const inDirectory = <A, E>(
  body: (directory: string) => Effect.Effect<A, E, FileSystem.FileSystem>,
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

        // With a copy of the tree for each step, a big run needs a lot of space.
        const file = new Database(`${directory}/history-1.sqlite`);
        const copies = file.query(
          "SELECT count(*) AS rows FROM entries WHERE key LIKE 'entry:%'",
        );
        expect(copies.get()).toEqual({ rows: 0 });
        file.close();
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
        const other = new Database(`${directory}/history-1.sqlite`);
        other.exec("DROP TABLE entries");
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
        const other = new Database(`${directory}/history-1.sqlite`);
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
        fs.stat(`${directory}/history-1.sqlite`),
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
        const other = new Database(`${directory}/history-1.sqlite`);
        other.exec("BEGIN IMMEDIATE");
        yield* log.record("work", Effect.void).pipe(Effect.replicateEffect(9));
        expect(yield* log.recent("work").pipe(Effect.flip)).toMatchObject({
          _tag: "RunHistoryUnavailable",
        });
        other.exec("ROLLBACK");
        other.close();
        yield* log.record("later", Effect.void);
        expect(yield* log.recent("later")).toHaveLength(1);
      }).pipe(
        Effect.provide(
          historyIn(directory).pipe(Layer.provide(Logger.layer([]))),
        ),
      ),
    ),
  15_000,
);

test("processes start in turn, and a new history is ready before its first run", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = `${directory}/history-1.sqlite`;
      const other = new Database(`${directory}/history.lock`);
      other.exec("BEGIN IMMEDIATE");
      const start = yield* Effect.gen(function* () {
        yield* RunLog;
        const history = new Database(file);
        const count = (table: string) =>
          history.query(`SELECT count(*) AS rows FROM ${table}`).get();
        const counts = [count("entries"), count("jobs")];
        history.close();
        return counts;
      }).pipe(Effect.provide(historyIn(directory)), Effect.forkChild);
      yield* Effect.sleep("200 millis");
      expect(yield* fs.exists(file)).toBe(false);
      other.close();

      const [entries, jobs] = yield* Fiber.join(start);
      expect(entries).not.toEqual({ rows: 0 });
      expect(jobs).toEqual({ rows: 0 });
    }),
  ));

test("a process finishes its history before it exits", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("last", Effect.void);
      }).pipe(Effect.provide(historyIn(directory)));

      const database = yield* openDatabase(`${directory}/history-1.sqlite`);
      expect(yield* database.jobs.dueAt(Infinity)).toEqual([]);
      yield* database.close;
    }),
  ));

test(
  "a process that still writes its history stops if the user asks again",
  () =>
    inDirectory((directory) =>
      Effect.gen(function* () {
        // To write this many takes more than ten seconds.
        const process = recordInProcess(directory, "many", 2_000);
        yield* Effect.promise(() => process.stdout.getReader().read());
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
          Effect.sync(() => new Database(`${directory}/history-1.sqlite`)),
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

test("a write that waits for another process does not stop a read", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const file = `${directory}/data.sqlite`;
      const database = yield* openDatabase(file);
      const storage = database.storageOf("mine");
      yield* storage.put("a", 1);
      const other = new Database(file);
      other.exec("BEGIN IMMEDIATE");
      const write = yield* Effect.forkChild(storage.put("a", 2), {
        startImmediately: true,
      });
      expect(yield* storage.get<number>("a")).toBe(1);
      expect(write.pollUnsafe()).toBeUndefined();
      other.exec("COMMIT");
      other.close();
      yield* Fiber.join(write);
      expect(yield* storage.get<number>("a")).toBe(2);
      yield* database.close;
    }),
  ));

test("a file that another process is creating is not a failure", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const failure = yield* openDatabase(`${directory}/no/data.sqlite`).pipe(
        Effect.flip,
      );
      expect(failure._tag).toBe("DatabaseFailed");
      const file = `${directory}/data.sqlite`;
      const creator = new Database(file);
      creator.exec("BEGIN EXCLUSIVE");
      const opening = yield* Effect.forkChild(openDatabase(file), {
        startImmediately: true,
      });
      yield* Effect.sleep("30 millis");
      expect(opening.pollUnsafe()).toBeUndefined();
      creator.exec("COMMIT");
      creator.close();
      const { close } = yield* Fiber.join(opening);
      yield* close;
    }),
  ));

test("a file that is too large is replaced, and only the last one is kept", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const open = Layer.build(
        localPlatformLayer({ directory, name: "history", maxBytes: 1 }),
      ).pipe(Effect.scoped);
      yield* fs.writeFileString(`${directory}/other-1.sqlite`, "not ours");
      // While a process uses the file, the others share it with that process.
      yield* open.pipe(
        Effect.andThen(open),
        Effect.provide(
          localPlatformLayer({ directory, name: "history", maxBytes: 1 }),
        ),
      );
      expect((yield* fs.readDirectory(directory)).toSorted()).toEqual([
        "history-1.sqlite",
        "history.lock",
        "other-1.sqlite",
      ]);
      yield* Effect.replicateEffect(open, 3);
      expect((yield* fs.readDirectory(directory)).toSorted()).toEqual([
        "history-3.sqlite",
        "history-4.sqlite",
        "history.lock",
        "other-1.sqlite",
      ]);
    }).pipe(Effect.provide([BunServices.layer, SecureRandom.layerWebCrypto])),
  ));

const model = { modelName: "Test", id: {}, sagas: [], legacyData: false };

const send = (object: Stub, method: string) =>
  object[method]?.().pipe(Effect.orDie) ?? Effect.die(`No ${method}`);

/** An object with one job: `start` schedules it, and `job` does it. */
const worker = (
  job: Effect.Effect<void>,
  after: Duration.Input = 0,
): ObjectImpl =>
  Effect.gen(function* () {
    const { make } = yield* Callbacks;
    const callback = yield* make("job", () => job);
    return {
      start: () =>
        callback.schedule("one", { after, payload: {} }).pipe(Effect.orDie),
      ping: () => Effect.void,
    };
  });

test("work that a process leaves undone is done by the next one", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const database = yield* openDatabase(`${directory}/jobs.sqlite`);
      const started = yield* Deferred.make<undefined>();
      const stop = yield* Deferred.make<undefined>();
      const first = yield* hostObjects(database).pipe(
        Effect.flatMap(({ declare }) =>
          declare(
            model,
            "Worker",
            worker(
              started.pipe(
                Deferred.succeed(undefined),
                Effect.andThen(Deferred.await(stop)),
              ),
            ),
          ),
        ),
      );
      const gone = {
        object: "Test.Removed/w",
        callback: "job",
        id: "one",
        due: 0,
        payload: "{}",
        progress: null,
      };
      yield* database.jobs.schedule(gone);
      const stuck = first.getByName("w");
      yield* send(stuck, "start");
      yield* Deferred.await(started);
      // A second wake-up must not hide the job in progress from other processes.
      yield* send(stuck, "start");
      yield* Effect.sleep("20 millis");
      expect(yield* database.jobs.dueAt(Infinity)).toHaveLength(2);

      const done = yield* Queue.unbounded<string>();
      const second = yield* hostObjects(database).pipe(
        Effect.flatMap(({ declare }) =>
          declare(
            model,
            "Worker",
            worker(
              Effect.sleep("20 millis").pipe(
                Effect.andThen(Queue.offer(done, "job")),
                Effect.asVoid,
              ),
            ),
          ),
        ),
      );
      const calls = send(second.getByName("other"), "ping");
      // The job is not late, so the process that has it can be alive. If both
      // run it, Domain puts it off for a minute.
      yield* calls;
      expect(yield* Queue.size(done)).toBe(0);

      const now = yield* Clock.currentTimeMillis;
      const late = { ...gone, object: "Test.Worker/w", due: now - 6_000 };
      yield* database.jobs.schedule(late);
      yield* calls;
      expect(yield* Queue.size(done)).toBe(1);
      expect(yield* database.jobs.dueAt(Infinity)).toMatchObject([gone]);
      yield* Deferred.succeed(stop, undefined);
    }).pipe(Effect.scoped),
  ));

test("a job runs again if it fails, or is scheduled again while it runs", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const database = yield* openDatabase(`${directory}/jobs.sqlite`);
      const runs = yield* Queue.unbounded<Deferred.Deferred<void>>();
      const job = Effect.gen(function* () {
        const result = yield* Deferred.make<void>();
        yield* Queue.offer(runs, result);
        yield* Deferred.await(result);
      });
      const { declare } = yield* hostObjects(database);
      const objects = yield* declare(model, "Worker", worker(job));
      const object = objects.getByName("w");

      yield* send(object, "start");
      const first = yield* Queue.take(runs);
      // It takes long, but this process has it, so another call does not wait.
      yield* TestClock.adjust("10 seconds");
      yield* send(objects.getByName("other"), "ping");
      yield* send(object, "start");
      yield* Deferred.succeed(first, undefined);
      const second = yield* Queue.take(runs);
      yield* TestClock.adjust("10 seconds");
      yield* send(objects.getByName("other"), "ping");
      yield* Deferred.die(second, "a job that fails");
      yield* TestClock.adjust("1 second");
      expect(yield* Queue.size(runs)).toBe(0);

      const third = yield* Queue.take(runs).pipe(
        Effect.raceFirst(
          TestClock.adjust("2 seconds").pipe(
            Effect.andThen(Effect.yieldNow),
            Effect.forever,
          ),
        ),
      );
      expect(yield* database.jobs.dueAt(Infinity)).toMatchObject([
        { attempts: 1 },
      ]);
      yield* Deferred.succeed(third, undefined);
    }).pipe(
      Effect.scoped,
      Effect.provide([TestClock.layer(), Logger.layer([])]),
    ),
  ));

test("calls to an object do not lose each other's changes", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const file = `${directory}/calls.sqlite`;
      const { declare } = yield* hostObjects(yield* openDatabase(file));
      const objects = yield* declare(
        model,
        "Counter",
        Effect.gen(function* () {
          const { storage } = yield* ObjectState;
          const read = () => storage.get<number>("count");
          return {
            read,
            add: () =>
              read().pipe(
                Effect.flatMap((count = 0) => storage.put("count", count + 1)),
              ),
          };
        }),
      );
      const object = objects.getByName("c");
      // Each write waits, so the next call starts before it is done.
      const other = new Database(file);
      other.exec("BEGIN IMMEDIATE");
      const calls = yield* Effect.replicateEffect(send(object, "add"), 10, {
        concurrency: "unbounded",
      }).pipe(Effect.forkChild);
      yield* Effect.sleep("50 millis");
      other.close();
      yield* Fiber.join(calls);
      expect(yield* send(object, "read")).toBe(10);
    }).pipe(Effect.scoped),
  ));

test("an object runs one job at a time, and an old schedule does not replace a new one", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const database = yield* openDatabase(`${directory}/jobs.sqlite`);
      const log = yield* Ref.make<ReadonlyArray<string>>([]);
      const note = (text: string) => Ref.update(log, (all) => [...all, text]);
      const { declare } = yield* hostObjects(database);
      const objects = yield* declare(
        model,
        "Worker",
        Effect.gen(function* () {
          const { make } = yield* Callbacks;
          const callback = yield* make("job", (name: string) =>
            note(`${name} starts`).pipe(
              Effect.andThen(Effect.sleep("10 seconds")),
              Effect.andThen(note(`${name} ends`)),
            ),
          );
          const later = (id: string, payload: string, progress: number) =>
            callback
              .schedule(id, { after: "1 second", payload, progress })
              .pipe(Effect.orDie);
          return {
            start: () =>
              later("one", "new", 2).pipe(
                Effect.andThen(later("one", "old", 1)),
                Effect.andThen(later("two", "other", 1)),
                Effect.andThen(later("three", "cancelled", 1)),
                Effect.andThen(callback.cancel("three")),
              ),
            status: () =>
              Effect.all([
                callback.getStatus("one"),
                callback.getStatus("three"),
              ]),
          };
        }),
      );
      const object = objects.getByName("w");
      yield* send(object, "start");
      expect(yield* send(object, "status")).toMatchObject([
        { progress: 2 },
        undefined,
      ]);
      yield* TestClock.adjust("30 seconds");
      const [first, second] = ["new", "other"].toSorted((a) =>
        (Ref.getUnsafe(log)[0] ?? "").startsWith(a) ? -1 : 1,
      );
      expect(yield* Ref.get(log)).toEqual([
        `${first} starts`,
        `${first} ends`,
        `${second} starts`,
        `${second} ends`,
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

test("an object that nothing uses is forgotten, but its jobs still run", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const database = yield* openDatabase(`${directory}/jobs.sqlite`);
      const done = yield* Queue.unbounded<string>();
      const built = yield* Ref.make(0);
      const stop = yield* Deferred.make<void>();
      const { declare } = yield* hostObjects(database);
      const objects = yield* declare(
        model,
        "Worker",
        Effect.gen(function* () {
          yield* Ref.update(built, (count) => count + 1);
          const state = yield* ObjectState;
          const job = Queue.offer(done, "job").pipe(Effect.asVoid);
          return {
            ...(yield* worker(job, "1 minute")),
            goOn: () => state.waitUntil(Deferred.await(stop)),
          };
        }),
      );
      const object = objects.getByName("w");
      yield* send(object, "start");
      yield* send(object, "ping");
      expect(yield* Ref.get(built)).toBe(1);
      yield* TestClock.adjust("30 seconds");
      expect(yield* Queue.size(done)).toBe(0);
      yield* TestClock.adjust("30 seconds");
      expect(yield* Queue.take(done)).toBe("job");
      expect(yield* Ref.get(built)).toBe(2);

      // Work in the background is use, also after the call that started it.
      yield* send(object, "goOn");
      yield* TestClock.adjust("30 seconds");
      yield* send(object, "ping");
      expect(yield* Ref.get(built)).toBe(2);
      yield* Deferred.succeed(stop, undefined);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

test("a transaction keeps everything or nothing, and other work waits", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const database = yield* openDatabase(`${directory}/data.sqlite`);
      const mine = database.storageOf("mine");
      const theirs = database.storageOf("theirs");
      yield* mine.put({ a: 1, "b:1": 1, "b:2": 2, c: 3 });
      yield* theirs.put({ kept: true, gone: true });

      const failed = yield* mine
        .transaction(
          mine
            .put("a", 2)
            .pipe(
              Effect.andThen(
                theirs
                  .delete("gone")
                  .pipe(
                    database.detached,
                    Effect.forkChild({ startImmediately: true }),
                  ),
              ),
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(Effect.fail("undo")),
            ),
        )
        .pipe(Effect.flip);
      expect(failed).toBe("undo");
      expect(yield* mine.get<number>("a")).toBe(1);
      yield* Effect.yieldNow;
      expect(yield* theirs.get("gone")).toBeUndefined();

      const keys = (options: Parameters<typeof mine.list>[0]) =>
        mine.list(options).pipe(Effect.map((rows) => [...rows.keys()]));
      expect(yield* keys({ prefix: "b:" })).toEqual(["b:1", "b:2"]);
      expect(yield* keys({ startAfter: "a", end: "c" })).toEqual([
        "b:1",
        "b:2",
      ]);
      expect(yield* keys({ start: "b:2", reverse: true, limit: 1 })).toEqual([
        "c",
      ]);
      expect(yield* mine.delete(["a", "b:1", "nope"])).toBe(2);
      expect(yield* theirs.list()).toEqual(new Map([["kept", true]]));
      yield* database.close;
    }),
  ));
