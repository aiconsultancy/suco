/* oxlint-disable effecttsgo/unstable-api-usage -- Alchemy provides its databases as effect/sql, and the Effect version is pinned */
import { expect, test } from "bun:test";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { Effect, Fiber, Layer, Option, Ref, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";
import { Ability, StateUnavailable } from "../src/ability/index.ts";
import { sqlHistory, sqlState } from "../src/alchemy/index.ts";
import { RunLog } from "../src/runs/index.ts";
import { AbilityStates } from "../src/state/index.ts";

class Broken extends Schema.TaggedError<Broken>()("Broken", {}) {}

const database = SqliteClient.layer({ filename: ":memory:" });

const total = { total: Schema.Int };
class Count extends Ability("count", {
  description: "Count its own calls.",
  effect: "writes",
  input: {},
  output: total,
  errors: [StateUnavailable],
  state: { fields: total, initial: { total: 0 } },
}) {}

const CountLive = Count.live(
  Effect.succeed((_, { modify }) =>
    modify(({ total: before }) => {
      const after = { total: before + 1 };
      return [after, after] as const;
    }),
  ),
);

const countRows = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient;
    const rows = yield* sql`SELECT * FROM ${sql(table)}`;
    return rows.length;
  });

test("a root run and its steps are in the database when it ends", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      const leaves = Effect.forEach(
        Array.from({ length: 40 }, (_, index) => index),
        (index) =>
          log
            .record("leaf", index === 7 ? Broken.make() : Effect.void)
            .pipe(Effect.ignore),
        { concurrency: "unbounded" },
      );
      yield* log.record("root", log.record("middle", leaves));
      expect(yield* countRows("suco_runs")).toBe(42);

      const [run, ...others] = yield* log.recent("leaf");
      expect(others).toEqual([]);
      const steps = run?.steps ?? [];
      const root = steps.find(({ ability }) => ability === "root");
      const middle = steps.find(({ ability }) => ability === "middle");
      const leavesOf = steps.filter(({ ability }) => ability === "leaf");
      expect(root).toMatchObject({ parentId: null, status: "succeeded" });
      expect(middle?.parentId).toBe(root?.runId ?? null);
      expect(leavesOf.every(({ parentId }) => parentId === middle?.runId)).toBe(
        true,
      );
      expect(
        leavesOf.filter(({ status }) => status === "failed"),
      ).toMatchObject([{ reason: "Broken" }]);
    }).pipe(Effect.provide(sqlHistory().pipe(Layer.provideMerge(database)))),
  ));

test("a run that has not ended is in the history, and an interrupted one too", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      const statusNow = log
        .recent("slow")
        .pipe(Effect.map(([run]) => run?.steps.map(({ status }) => status)));
      const inside = yield* Ref.make<ReadonlyArray<string> | undefined>([]);
      const fiber = yield* log
        .record(
          "slow",
          statusNow.pipe(
            Effect.orDie,
            Effect.flatMap((status) => Ref.set(inside, status)),
            Effect.andThen(Effect.never),
          ),
        )
        .pipe(Effect.forkChild);
      yield* Ref.get(inside).pipe(
        Effect.repeat({ until: (status) => status?.length === 1 }),
      );
      expect(yield* Ref.get(inside)).toEqual(["running"]);
      yield* Fiber.interrupt(fiber);
      const [run] = yield* log.recent("slow");
      expect(run?.steps).toMatchObject([
        { status: "failed", reason: "interrupted" },
      ]);
    }).pipe(Effect.provide(sqlHistory().pipe(Layer.provideMerge(database)))),
  ));

test("the history shows the last five root runs, oldest first", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      yield* Effect.forEach([1, 2, 3, 4, 5, 6, 7], (index) =>
        log
          .record("often", index === 7 ? Broken.make() : Effect.void)
          .pipe(Effect.ignore),
      );
      yield* log.record("other", Effect.void);
      const runs = yield* log.recent("often");
      expect(runs).toHaveLength(5);
      expect(runs.at(-1)?.steps[0]?.reason).toBe("Broken");
      const ids = runs.map(({ rootId }) => String(rootId));
      expect(ids).toEqual(ids.toSorted((a, b) => a.localeCompare(b)));
    }).pipe(Effect.provide(sqlHistory().pipe(Layer.provideMerge(database)))),
  ));

test("old runs are removed after the time that a program chose", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      yield* log.record("old", Effect.void);
      yield* TestClock.adjust("23 hours");
      yield* log.record("new", Effect.void);
      expect(yield* log.recent("old")).toHaveLength(1);
      yield* TestClock.adjust("2 hours");
      expect(yield* log.recent("old")).toHaveLength(0);
      expect(yield* log.recent("new")).toHaveLength(1);
    }).pipe(
      Effect.provide([
        sqlHistory({ keepFor: "1 day" }).pipe(Layer.provideMerge(database)),
        TestClock.layer(),
      ]),
    ),
  ));

test("runs are removed on time if a program keeps them for minutes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      yield* log.record("old", Effect.void);
      yield* TestClock.adjust("11 minutes");
      expect(yield* log.recent("old")).toHaveLength(0);
    }).pipe(
      Effect.provide([
        sqlHistory({ keepFor: "10 minutes" }).pipe(
          Layer.provideMerge(database),
        ),
        TestClock.layer(),
      ]),
    ),
  ));

test("a root run has not ended if the database does not have all its steps", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      const sql = yield* SqlClient;
      yield* log.record("first", Effect.void);
      yield* sql`CREATE TRIGGER refuse BEFORE INSERT ON suco_runs
        WHEN NEW.ability = 'last' BEGIN SELECT RAISE(ABORT, 'no'); END`;
      const steps = Effect.forEach(
        Array.from({ length: 20 }, () => "step"),
        (step) => log.record(step, Effect.void),
      );
      yield* log.record(
        "root",
        steps.pipe(Effect.andThen(log.record("last", Effect.void))),
      );
      const [run] = yield* log.recent("root");
      // The first steps are there, and the root run looks like it still runs.
      const abilities = (run?.steps ?? []).map(({ ability }) =>
        String(ability),
      );
      expect(abilities).toEqual([
        "root",
        ...Array.from({ length: 14 }, () => "step"),
      ]);
      expect(run?.steps[0]?.status).toBe("running");
    }).pipe(Effect.provide(sqlHistory().pipe(Layer.provideMerge(database)))),
  ));

test("it works with a client that renames columns", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      yield* log.record("root", Effect.void);
      expect(yield* log.recent("root")).toHaveLength(1);
      const { slot } = yield* AbilityStates;
      const { modify, read } = slot("a", "project");
      yield* modify(() => Effect.succeed([undefined, Option.some(1)]));
      expect(yield* read).toEqual(Option.some(1));
    }).pipe(
      Effect.provide(
        Layer.merge(sqlHistory(), sqlState).pipe(
          Layer.provide(
            SqliteClient.layer({
              filename: ":memory:",
              transformResultNames: (name) => name.toUpperCase(),
            }),
          ),
        ),
      ),
    ),
  ));

test("an ability works when its history cannot be kept", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      // It takes the name of the table, and nothing can write to it.
      yield* sql`CREATE VIEW suco_runs AS SELECT 1`;
      const log = yield* RunLog;
      expect(yield* log.record("root", Effect.succeed(1))).toBe(1);
      const error = yield* Effect.flip(log.recent("root"));
      expect(error._tag).toBe("RunHistoryUnavailable");
    }).pipe(Effect.provide(sqlHistory().pipe(Layer.provideMerge(database)))),
  ));

test("no call loses a change of the state that another one makes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { slot } = yield* AbilityStates;
      const { modify } = slot("shared", "project");
      const addOne = modify((stored) => {
        const next = Number(Option.getOrElse(stored, () => 0)) + 1;
        // The other calls read the same state meanwhile.
        return Effect.sleep("2 millis").pipe(
          Effect.as([next, Option.some(next)] as const),
        );
      });
      const totals = yield* Effect.all(
        Array.from({ length: 6 }, () => addOne),
        { concurrency: "unbounded" },
      );
      expect(totals.toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    }).pipe(Effect.provide(sqlState.pipe(Layer.provideMerge(database)))),
  ));

test("state is read, cleared and set again", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const count = yield* Count;
      const bound = yield* CountLive.bound;
      const remembered = yield* Effect.fromOption(bound.state);
      yield* count({});
      expect(yield* count({})).toEqual({ total: 2 });
      expect(yield* remembered.stored).toMatchObject({ value: { total: 2 } });
      yield* remembered.clear;
      expect(yield* countRows("suco_state")).toBe(0);
      expect(yield* count({})).toEqual({ total: 1 });
    }).pipe(
      Effect.provide(
        CountLive.layer.pipe(
          Layer.provideMerge(sqlState),
          Layer.provideMerge(database),
          Layer.provide(RunLog.layerNoop),
        ),
      ),
    ),
  ));

test("state that another call always changes first is unavailable", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { slot } = yield* AbilityStates;
      const { modify } = slot("busy", "project");
      const sql = yield* SqlClient;
      const tries = yield* Ref.make(0);
      const error = yield* modify(() =>
        Ref.updateAndGet(tries, (count) => count + 1).pipe(
          Effect.tap(
            (now) =>
              sql`INSERT INTO suco_state ${sql.insert({ scope: "project", ability: "busy", value: String(now) })}
                ON CONFLICT (scope, ability) DO UPDATE SET value = excluded.value`,
          ),
          Effect.orDie,
          Effect.map(
            (now) => [now, Schema.decodeOption(Schema.Unknown)(-now)] as const,
          ),
        ),
      ).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "StateUnavailable",
        reason: "Too many other calls change it at this time",
      });
      expect(yield* Ref.get(tries)).toBe(20);
    }).pipe(Effect.provide(sqlState.pipe(Layer.provideMerge(database)))),
  ));
