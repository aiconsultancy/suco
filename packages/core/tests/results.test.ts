import { expect, test } from "bun:test";
import {
  ConfigProvider,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import { ReadResults, ReadResultsLive } from "suco/history";
import { Ability } from "../src/ability/index.ts";
import { RunLog } from "../src/runs/index.ts";
import { AbilityStates, memoryStatesLayer } from "../src/state/index.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}
const at = Schema.DateTimeUtcFromString;
const TIME = "2026-12-24T07:00:00.000Z";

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

class Forget extends Ability("forget", {
  description: "Keep nothing.",
  effect: "reads",
  input: {},
  output: {},
}) {}
const ForgetLive = Forget.live(Effect.succeed(() => Effect.succeed({})));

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

const measure = (size: number) =>
  MeasureLive.bound.pipe(
    Effect.flatMap((bound) => bound.invoke({ size, at: TIME })),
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

test("kept results record successes, respect byte/UTF-8 limits, redact secrets, and clear", () =>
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

      const { stored, clear } = (yield* MeasureLive.bound).results;
      yield* clear;
      expect(yield* stored).toEqual([]);
      yield* (yield* Forget)({});
      expect(yield* read({ ability: "forget" })).toEqual({ results: [] });

      yield* Effect.forEach([800_000, 700_000, 1], measure);
      expect((yield* sizesOf(3)).map(({ length }) => length)).toEqual([
        700_000, 1,
      ]);
      expect(yield* measure(1_600_000)).toMatchObject({ at: TIME });
      expect(yield* sizesOf()).toEqual(["x"]);

      const states = yield* AbilityStates;
      const kept = { at: TIME, input: {}, output: "é".repeat(750_000) };
      yield* states
        .slot("measure.results", "project")
        .modify(() => Effect.succeed([undefined, Option.some([kept])]));
      yield* measure(1);
      expect(yield* sizesOf(3)).toEqual(["x"]);

      const send = yield* Send;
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

test("a result that JSON cannot represent is skipped without failing the ability", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* (yield* Send)({ text: "" })).toEqual({ sent: 1n });
      expect(yield* (yield* ReadResults)({ ability: "send" })).toEqual({
        results: [],
      });
    }).pipe(Effect.provide(freshAbilities({}))),
  ));

test("corrupt stored results do not break the ability and guide the user to clear", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* measure(2)).toEqual({ text: "xx", at: TIME });
      const { ability, reason } = yield* Effect.flip(
        (yield* ReadResults)({ ability: "measure" }),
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
