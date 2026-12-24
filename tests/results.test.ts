import { expect, test } from "bun:test";
import {
  ConfigProvider,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import { ReadResults } from "../src/abilities/read-results/contract.ts";
import { ReadResultsLive } from "../src/abilities/read-results/live.ts";
import { Ability } from "../src/ability/index.ts";
import { RunLog } from "../src/runs/index.ts";
import { AbilityStates, memoryStatesLayer } from "../src/state/index.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

const at = Schema.DateTimeUtcFromString;
class Measure extends Ability("measure", {
  description: "Measure a size at a time.",
  effect: "reads",
  input: { size: Schema.Int, at },
  output: { text: Schema.String, at },
  errors: [Refused],
  keepResults: 3,
}) {}

const MeasureLive = Measure.live(
  Effect.succeed(({ size, at: time }) =>
    size < 0
      ? Refused.make()
      : Effect.succeed({ text: "x".repeat(size), at: time }),
  ),
);

/** The same, but it keeps nothing. */
class Forget extends Ability("forget", {
  description: "Keep nothing.",
  effect: "reads",
  input: {},
  output: {},
}) {}

const ForgetLive = Forget.live(Effect.succeed(() => Effect.succeed({})));

/** It has a secret, and a result that no JSON can have if `text` is empty. */
class Send extends Ability("send", {
  description: "Send a text.",
  effect: "writes",
  input: { text: Schema.String.check(Schema.isPattern(/^[a-z -]*$/u)) },
  output: { sent: Schema.Unknown },
  secrets: { SEND_KEY: "a key" },
  keepResults: 2,
}) {}

const SendLive = Send.live(
  Effect.succeed(({ text }) =>
    Effect.succeed({ sent: text === "" ? 1n : text }),
  ),
);

const abilities = Layer.mergeAll(
  MeasureLive.layer,
  ForgetLive.layer,
  SendLive.layer,
  ReadResultsLive.layer,
);

/** Each test has its own. */
const freshAbilities = (
  env: Readonly<Record<string, string>> = { SEND_KEY: "not-a-real-one" },
) =>
  abilities.pipe(
    Layer.provideMerge(memoryStatesLayer),
    Layer.provide([
      RunLog.layerNoop,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
    ]),
  );

const TIME = "2026-12-24T07:00:00.000Z";
const measure = (size: number) =>
  Effect.gen(function* () {
    const bound = yield* MeasureLive.bound;
    return yield* bound.invoke({ size, at: TIME });
  });
const sizesOf = (limit?: number) =>
  Effect.gen(function* () {
    const read = yield* ReadResults;
    const { results } = yield* read({
      ability: "measure",
      ...(limit === undefined ? {} : { limit }),
    });
    return results.map(({ output }) =>
      Predicate.hasProperty(output, "text") ? String(output.text) : "",
    );
  });

test("the last results are there with their inputs, and older ones are not", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const read = yield* ReadResults;
      expect(yield* read({ ability: "measure" })).toEqual({ results: [] });

      yield* Effect.forEach([1, 2, 3, 4], measure);
      yield* Effect.ignore(measure(-1));
      expect(yield* read({ ability: "measure" })).toEqual({
        results: [
          {
            at: expect.stringMatching(/^\d{4}-.*Z$/u),
            input: { size: 4, at: TIME },
            output: { text: "xxxx", at: TIME },
          },
        ],
      });
      expect(yield* sizesOf(100)).toEqual(["xx", "xxx", "xxxx"]);

      const forget = yield* Forget;
      yield* forget({});
      expect(yield* read({ ability: "forget" })).toEqual({ results: [] });
    }).pipe(Effect.provide(freshAbilities())),
  ));

test("large results are forgotten sooner, and one that is too large is not kept", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach([800_000, 700_000, 1], measure);
      expect((yield* sizesOf(3)).map(({ length }) => length)).toEqual([
        700_000, 1,
      ]);
      expect(yield* measure(1_600_000)).toMatchObject({ at: TIME });
      expect(yield* sizesOf()).toEqual(["x"]);
    }).pipe(Effect.provide(freshAbilities())),
  ));

test("the size is in bytes, and not in characters", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const states = yield* AbilityStates;
      const kept = { at: TIME, input: {}, output: "é".repeat(750_000) };
      yield* states
        .slot("measure.results", "project")
        .modify(() => Effect.succeed([undefined, Option.some([kept])]));
      yield* measure(1);
      expect(yield* sizesOf(3)).toEqual(["x"]);
    }).pipe(Effect.provide(freshAbilities())),
  ));

test("a secret is not in what an ability keeps", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const send = yield* Send;
      const read = yield* ReadResults;
      yield* send({ text: "with not-a-real-one" });
      expect(yield* read({ ability: "send" })).toMatchObject({
        results: [
          {
            input: { text: "with <redacted>" },
            output: { sent: "with <redacted>" },
          },
        ],
      });
    }).pipe(Effect.provide(freshAbilities())),
  ));

test("a result that JSON cannot have is not kept, and the ability still gives it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const send = yield* Send;
      const read = yield* ReadResults;
      expect(yield* send({ text: "" })).toEqual({ sent: 1n });
      expect(yield* read({ ability: "send" })).toEqual({ results: [] });
    }).pipe(Effect.provide(freshAbilities({}))),
  ));

test("a user can clear the results", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* measure(1);
      const { stored, clear } = (yield* MeasureLive.bound).results;
      expect(yield* stored).toHaveLength(1);
      yield* clear;
      expect(yield* stored).toEqual([]);
    }).pipe(Effect.provide(freshAbilities())),
  ));

test("an ability works when its results cannot be kept or read", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* measure(2)).toEqual({ text: "xx", at: TIME });
      const read = yield* ReadResults;
      const { ability, reason } = yield* Effect.flip(
        read({ ability: "measure" }),
      );
      expect(ability).toBe("measure");
      expect(reason).toContain("suco state measure --clear");
    }).pipe(
      Effect.provide(
        abilities.pipe(
          Layer.provide([
            Layer.succeed(AbilityStates, {
              slot: () => ({
                read: Effect.succeedSome("not a list"),
                modify: (change) =>
                  change(Option.some("not a list")).pipe(
                    Effect.map(([result]) => result),
                  ),
              }),
            }),
            RunLog.layerNoop,
          ]),
        ),
      ),
    ),
  ));
