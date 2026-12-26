/* oxlint-disable effecttsgo/unstable-api-usage -- Alchemy provides its databases as effect/sql, and the Effect version is pinned */
import { expect, test } from "bun:test";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import {
  type Duration,
  Effect,
  Fiber,
  Layer,
  Logger,
  Option,
  Ref,
  Schema,
} from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";
import { Ability, StateUnavailable } from "suco";
import { CurrentCaller, RunLog } from "suco/runs";
import { AbilityStates } from "suco/state";
import { sqlHistory, sqlState } from "../src/index.ts";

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
const CountImplementation = Count.implement(
  Effect.succeed((_, { modify }) =>
    modify(({ total: before }) => {
      const after = { total: before + 1 };
      return [after, after] as const;
    }),
  ),
);

const countRows = (table: string) =>
  SqlClient.pipe(
    Effect.flatMap((sql) => sql`SELECT * FROM ${sql(table)}`),
    Effect.map((rows) => rows.length),
  );
const withHistory = (keepFor?: Duration.Input) =>
  sqlHistory(keepFor === undefined ? {} : { keepFor }).pipe(
    Layer.provideMerge(database),
  );

test("sqlHistory records trees, running/interrupted runs, and returns last five oldest first", () =>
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

      const [run, ...others] = yield* log.recent({ ability: "leaf" });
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

      // Running run is visible mid-flight and marked interrupted on cancel.
      const inside = yield* Ref.make<ReadonlyArray<string> | undefined>([]);
      const fiber = yield* log
        .record(
          "slow",
          log.recent({ ability: "slow" }).pipe(
            Effect.map(([r]) => r?.steps.map(({ status }) => status)),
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
      expect((yield* log.recent({ ability: "slow" }))[0]?.steps).toMatchObject([
        { status: "failed", reason: "interrupted" },
      ]);

      // Last five root runs are returned oldest first.
      yield* Effect.forEach([1, 2, 3, 4, 5, 6, 7], (index) =>
        log
          .record("often", index === 7 ? Broken.make() : Effect.void)
          .pipe(Effect.ignore),
      );
      yield* log.record("other", Effect.void);
      const recent = yield* log.recent({ ability: "often" });
      expect(recent).toHaveLength(5);
      expect(recent.at(-1)?.steps[0]?.reason).toBe("Broken");
      const ids = recent.map(({ rootId }) => String(rootId));
      expect(ids).toEqual(ids.toSorted((a, b) => a.localeCompare(b)));
    }).pipe(Effect.provide(withHistory())),
  ));

test("sqlHistory finds the runs of a session and of a name", () => {
  const warnings: Array<unknown> = [];
  const logger = Logger.make(({ message }) => {
    warnings.push(message);
  });
  return Effect.gen(function* () {
    const log = yield* RunLog;
    const callers = [
      { session: "a", trace: "release" },
      { session: "b", trace: "release" },
      { session: null, trace: null },
    ];
    yield* Effect.forEach(callers, (caller) =>
      log
        .record("work", log.record("step", Effect.void))
        .pipe(Effect.provideService(CurrentCaller, caller)),
    );
    const [a, b] = callers;
    const both = { trace: "release", ability: "step" };
    expect(yield* log.recent({})).toMatchObject(callers);
    expect(yield* log.recent({ limit: 1 })).toMatchObject(callers.slice(-1));
    expect(yield* log.recent({ session: "b" })).toMatchObject([
      { ...b, steps: [{ ability: "work" }, { ability: "step" }] },
    ]);
    expect(yield* log.recent(both)).toMatchObject([a, b]);
    expect(yield* log.recent({ ...both, session: "c" })).toEqual([]);
    expect(yield* countRows("suco_callers")).toBe(2);
    expect(warnings).toEqual([]);

    // The first write of this one fails, and the last one has all of it.
    const sql = yield* SqlClient;
    yield* sql`CREATE TRIGGER no_start BEFORE INSERT ON suco_runs
      WHEN NEW.status = 'running' BEGIN SELECT RAISE(ABORT, 'no'); END`;
    const late = { session: "d", trace: null };
    yield* log
      .record("late", Effect.void)
      .pipe(Effect.provideService(CurrentCaller, late));
    expect(yield* log.recent({ session: "d" })).toMatchObject([
      { ...late, steps: [{ ability: "late", status: "succeeded" }] },
    ]);
    yield* TestClock.adjust("2 hours");
    expect(yield* log.recent({})).toEqual([]);
    expect(yield* countRows("suco_callers")).toBe(0);
  }).pipe(
    Effect.provide([
      withHistory("1 hour"),
      TestClock.layer(),
      Logger.layer([logger]),
    ]),
    Effect.runPromise,
  );
});

test.each<readonly [string, Duration.Input, Duration.Input, Duration.Input]>([
  ["days", "1 day", "23 hours", "2 hours"],
  ["minutes", "10 minutes", "5 minutes", "6 minutes"],
])("sqlHistory evicts runs after keepFor (%s)", (_, keepFor, before, after) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const log = yield* RunLog;
      yield* log.record("old", Effect.void);
      yield* TestClock.adjust(before);
      yield* log.record("new", Effect.void);
      expect(yield* log.recent({ ability: "old" })).toHaveLength(1);
      yield* TestClock.adjust(after);
      expect(yield* log.recent({ ability: "old" })).toHaveLength(0);
      expect(yield* log.recent({ ability: "new" })).toHaveLength(1);
    }).pipe(Effect.provide([withHistory(keepFor), TestClock.layer()])),
  ),
);

test("sqlHistory handles partial chunk failure, column transforms, and unwritable tables", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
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
        const [run] = yield* log.recent({ ability: "root" });
        expect(
          (run?.steps ?? []).map(({ ability }) => String(ability)),
        ).toEqual(["root", ...Array.from({ length: 14 }, () => "step")]);
        expect(run?.steps[0]?.status).toBe("running");
      }).pipe(Effect.provide(withHistory()));

      // Client column name transforms do not break history or state.
      yield* Effect.gen(function* () {
        const log = yield* RunLog;
        yield* log.record("root", Effect.void);
        expect(yield* log.recent({ ability: "root" })).toHaveLength(1);
        const { modify, read } = (yield* AbilityStates).slot("a", "project");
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
      );

      // Unwritable history table never fails the ability itself.
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient;
        yield* sql`CREATE VIEW suco_runs AS SELECT 1`;
        const log = yield* RunLog;
        expect(yield* log.record("root", Effect.succeed(1))).toBe(1);
        expect((yield* Effect.flip(log.recent({ ability: "root" })))._tag).toBe(
          "RunHistoryUnavailable",
        );
      }).pipe(Effect.provide(withHistory()));
    }),
  ));

test("sqlState serializes concurrent writes, clears, and bounds CAS retries", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { slot } = yield* AbilityStates;
      const { modify } = slot("shared", "project");
      const addOne = modify((stored) => {
        const next = Number(Option.getOrElse(stored, () => 0)) + 1;
        return Effect.sleep("2 millis").pipe(
          Effect.as([next, Option.some(next)] as const),
        );
      });
      const totals = yield* Effect.all(
        Array.from({ length: 6 }, () => addOne),
        { concurrency: "unbounded" },
      );
      expect(totals.toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);

      const count = yield* Count;
      const remembered = yield* Effect.fromOption(
        (yield* CountImplementation.bound).state,
      );
      yield* count({});
      expect(yield* count({})).toEqual({ total: 2 });
      expect(yield* remembered.stored).toMatchObject({ value: { total: 2 } });
      yield* remembered.clear;
      expect(yield* countRows("suco_state")).toBe(1);
      expect(yield* count({})).toEqual({ total: 1 });

      const sql = yield* SqlClient;
      const tries = yield* Ref.make(0);
      const error = yield* slot("busy", "project")
        .modify(() =>
          Ref.updateAndGet(tries, (n) => n + 1).pipe(
            Effect.tap(
              (now) =>
                sql`INSERT INTO suco_state ${sql.insert({ scope: "project", ability: "busy", value: String(now) })}
                  ON CONFLICT (scope, ability) DO UPDATE SET value = excluded.value`,
            ),
            Effect.orDie,
            Effect.map(
              (now) =>
                [now, Schema.decodeOption(Schema.Unknown)(-now)] as const,
            ),
          ),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "StateUnavailable",
        reason: "Too many other calls change it at this time",
      });
      expect(yield* Ref.get(tries)).toBe(20);
    }).pipe(
      Effect.provide(
        CountImplementation.layer.pipe(
          Layer.provideMerge(sqlState),
          Layer.provideMerge(database),
          Layer.provide(RunLog.layerNoop),
        ),
      ),
    ),
  ));
