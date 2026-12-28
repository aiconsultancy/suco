import { expect, test } from "bun:test";
import {
  ConfigProvider,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import { ReadResults, ReadResultsImplementation } from "suco/history";
import { Ability, lastResult, StateUnavailable } from "../src/ability/index.ts";
import { RunLog } from "../src/runs/index.ts";
import {
  AbilityStates,
  memoryStatesLayer,
  optimisticSlot,
} from "../src/state/index.ts";

const TIME = "2026-12-24T07:00:00.000Z";

test("a call sees only its own latest result for the same encoded input", () => {
  class Recall extends Ability("recall", {
    description: "Recall.",
    effect: "reads",
    input: { id: Schema.NumberFromString },
    output: { previous: Schema.Json },
    keepResults: 3,
    errors: [StateUnavailable],
  }) {}
  const recall = Recall.implement(
    Effect.succeed(() =>
      Effect.map(lastResult, (previous) => ({
        previous: Option.getOrNull(previous),
      })),
    ),
  );
  return Effect.gen(function* () {
    const call = yield* Recall;
    yield* call({ id: 1 });
    expect(yield* call({ id: 2 })).toEqual({ previous: null });
    expect(yield* call({ id: 1 })).toEqual({
      previous: { at: expect.any(String), output: { previous: null } },
    });
  }).pipe(
    Effect.provide(
      recall.layer.pipe(Layer.provide([memoryStatesLayer, RunLog.layerNoop])),
    ),
    Effect.runPromise,
  );
});

class Measure extends Ability("measure", {
  description: "Measure size.",
  effect: "reads",
  input: { size: Schema.Int },
  output: { text: Schema.String },
  keepResults: 3,
}) {}
const MeasureImplementation = Measure.implement(
  Effect.succeed(({ size }) => Effect.succeed({ text: "x".repeat(size) })),
);

class Send extends Ability("send", {
  description: "Send a text.",
  effect: "writes",
  input: { text: Schema.String },
  output: { sent: Schema.Unknown },
  secrets: { SEND_KEY: "a key" },
  keepResults: 2,
}) {}
const SendImplementation = Send.implement(
  Effect.succeed(({ text }) =>
    Effect.succeed({ sent: text === "" ? 1n : text }),
  ),
);

const abilities = Layer.mergeAll(
  MeasureImplementation.layer,
  SendImplementation.layer,
  ReadResultsImplementation.layer,
);
const withMemory = (env: Readonly<Record<string, string>> = {}) =>
  abilities.pipe(
    Layer.provideMerge(memoryStatesLayer),
    Layer.provide([
      RunLog.layerNoop,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
    ]),
  );

const sizesOf = (limit?: number) =>
  ReadResults.pipe(
    Effect.flatMap((read) =>
      read({ ability: "measure", ...(limit === undefined ? {} : { limit }) }),
    ),
    Effect.map(({ results }) =>
      results.map(({ output }) =>
        Predicate.hasProperty(output, "text") ? String(output.text) : "",
      ),
    ),
  );

test("kept results enforce UTF-8 byte limits, redact secrets, and skip non-JSON values", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const measure = yield* Measure;
      yield* Effect.forEach([1, 2, 3, 4], (size) => measure({ size }));
      expect(yield* sizesOf(10)).toEqual(["xx", "xxx", "xxxx"]);
      yield* Effect.forEach([800_000, 700_000, 1], (size) => measure({ size }));
      expect((yield* sizesOf(3)).map(({ length }) => length)).toEqual([
        700_000, 1,
      ]);
      expect(yield* measure({ size: 1_600_000 })).toEqual({
        text: "x".repeat(1_600_000),
      });
      expect(yield* sizesOf()).toEqual(["x"]);

      // Size is measured in UTF-8 bytes, not JS string length.
      yield* (yield* AbilityStates)
        .slot("measure.results", "project")
        .modify(() =>
          Effect.succeed([
            undefined,
            Option.some([{ at: TIME, input: {}, output: "é".repeat(750_000) }]),
          ]),
        );
      yield* measure({ size: 1 });
      expect(yield* sizesOf(3)).toEqual(["x"]);

      yield* (yield* Send)({ text: "with not-a-real-one" });
      expect(yield* (yield* ReadResults)({ ability: "send" })).toMatchObject({
        results: [
          {
            input: { text: "with <redacted>" },
            output: { sent: "with <redacted>" },
          },
        ],
      });
    }).pipe(Effect.provide(withMemory({ SEND_KEY: "not-a-real-one" }))),
  ));

test("non-JSON output and corrupt result slots do not fail the ability", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        expect(yield* (yield* Send)({ text: "" })).toEqual({ sent: 1n });
        expect(yield* (yield* ReadResults)({ ability: "send" })).toEqual({
          results: [],
        });
      }).pipe(Effect.provide(withMemory()));

      const corrupt = Layer.succeed(AbilityStates, {
        slot: () => ({
          read: Effect.succeedSome("not a list"),
          modify: (fn) =>
            fn(Option.some("not a list")).pipe(Effect.map(([res]) => res)),
        }),
      });
      yield* Effect.gen(function* () {
        expect(yield* (yield* Measure)({ size: 2 })).toEqual({ text: "xx" });
        const err = yield* Effect.flip(
          (yield* ReadResults)({ ability: "measure" }),
        );
        expect(err.ability).toBe("measure");
        expect(err.reason).toContain("suco state measure --clear");
      }).pipe(
        Effect.provide(
          abilities.pipe(Layer.provide([corrupt, RunLog.layerNoop])),
        ),
      );
    }),
  ));

test("a change that others always outrun ends after 100 tries, in one place", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const places = yield* Ref.make(0);
      const tries = yield* Ref.make(0);
      const { modify } = optimisticSlot(
        "busy",
        Ref.update(places, (n) => n + 1).pipe(
          Effect.as({
            read: Effect.succeed({ text: Option.none() }),
            swap: () => Ref.update(tries, (n) => n + 1).pipe(Effect.as(false)),
          }),
        ),
      );
      const change = yield* modify(() =>
        Effect.succeed([undefined, Option.some(1)] as const),
      ).pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("3 seconds");
      expect(yield* Fiber.join(change)).toMatchObject({
        _tag: "StateUnavailable",
        ability: "busy",
        reason: "Too many other calls change it at this time",
      });
      expect(yield* Ref.get(tries)).toBe(100);
      expect(yield* Ref.get(places)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

test("a slow change in memory stops no other one, and none is lost", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { slot } = yield* AbilityStates;
      const go = yield* Deferred.make<void>();
      const addOne = (ability: string, wait: Effect.Effect<void>) =>
        slot(ability, "project").modify((stored) => {
          const next = Number(Option.getOrElse(stored, () => 0)) + 1;
          return Effect.as(wait, [next, Option.some(next)] as const);
        });
      const slow = yield* Effect.forEach(
        ["a", "a", "a"],
        (ability) => addOne(ability, Deferred.await(go)),
        { concurrency: "unbounded" },
      ).pipe(Effect.forkChild({ startImmediately: true }));
      expect(yield* addOne("b", Effect.void)).toBe(1);
      expect(yield* addOne("a", Effect.void)).toBe(1);
      yield* Deferred.succeed(go, undefined);
      const totals = yield* Fiber.join(slow);
      expect(totals.toSorted((a, b) => a - b)).toEqual([2, 3, 4]);
      expect(yield* slot("a", "project").read).toEqual(Option.some(4));
    }).pipe(Effect.provide(memoryStatesLayer)),
  ));
