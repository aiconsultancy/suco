import { expect, test } from "bun:test";
import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import { Ability } from "../src/ability/index.ts";
import { Catalogue } from "../src/catalogue/index.ts";
import { RunLog } from "../src/runs/index.ts";
import { memoryStatesLayer } from "../src/state/index.ts";

/** It fits each object, because its only field can be missing. */
const Loose = Schema.Struct({ a: Schema.optionalKey(Schema.String) });
const Other = Schema.Struct({ b: Schema.String });
const Either = Schema.Union([Loose, Other]);
/** `<redacted>` in place of a secret breaks this rule. */
const Plain = Schema.String.check(Schema.isPattern(/^[^<]*$/u));
const Ruled = Schema.Union([Loose, Schema.Struct({ b: Plain })]);
const Texts = Schema.Record(Schema.String, Schema.String);
const Lists = Schema.Union([Schema.Array(Loose), Schema.Array(Other)]);
const OrTuple = Schema.Union([Schema.Array(Loose), Schema.Tuple([Other])]);
const Nested = Schema.Union([
  Schema.Struct({ in: Loose }),
  Schema.Struct({ in: Other }),
]);

/** An ability that puts its input in its state, and gives what it reads there. */
const passing = (value: Schema.Codec<unknown, unknown>) => {
  class Pass extends Ability("pass", {
    description: "Give the value back.",
    effect: "writes",
    input: { value },
    output: { value },
    state: { fields: { last: value }, initial: { last: {} } },
    secrets: { KEY: "a key" },
    keepResults: 1,
  }) {}
  return Pass.implement(
    Effect.succeed((given, { modify, get }) =>
      modify(() => [undefined, { last: given.value }]).pipe(
        Effect.andThen(get),
        Effect.map(({ last }) => ({ value: last })),
        Effect.orDie,
      ),
    ),
  );
};

test.each<
  readonly [string, Schema.Codec<unknown, unknown>, (b: string) => Schema.Json]
>([
  ["an object", Either, (b) => ({ b })],
  ["an object with a rule", Ruled, (b) => ({ b })],
  ["a list", Schema.Array(Either), (b) => [{ a: "x" }, { b }]],
  ["one of two lists", Lists, (b) => [{ b }]],
  ["a list that has an item", Schema.NonEmptyArray(Either), (b) => [{ b }]],
  ["a tuple", OrTuple, (b) => [{ b }]],
  ["a record", Schema.Union([Loose, Texts]), (b) => ({ b, c: "y" })],
  [
    "what a record has",
    Schema.Record(Schema.String, Either),
    (b) => ({ c: { b } }),
  ],
  ["any JSON", Schema.Union([Loose, Schema.Json]), (b) => ({ b, c: [1] })],
  ["an object in an object", Nested, (b) => ({ in: { b } })],
])("nobody who reads %s of a union loses a field", (_, schema, valueWith) =>
  Effect.gen(function* () {
    const ability = passing(schema);
    // To hide a secret, Suco reads and writes the value once more.
    for (const env of [{}, { KEY: "not-a-real-one" }]) {
      const value = valueWith("with not-a-real-one");
      const seen =
        "KEY" in env ? { value: valueWith("with <redacted>") } : { value };
      yield* Effect.gen(function* () {
        const pass = yield* (yield* Catalogue).get("pass");
        expect(yield* pass.invoke({ value })).toEqual(seen);
        expect(yield* pass.results.stored).toMatchObject([
          { input: seen, output: seen },
        ]);
        const { stored } = yield* Effect.fromOption(pass.state);
        expect(yield* stored).toEqual(Option.some({ last: value }));
      }).pipe(
        Effect.provide(
          Catalogue.layer([ability]).pipe(
            Layer.provide([
              RunLog.layerNoop,
              memoryStatesLayer,
              ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
            ]),
          ),
        ),
      );
    }
  }).pipe(Effect.runPromise),
);

test("a field that is not in the contract does not come out", () => {
  class Extra extends Ability("extra", {
    description: "Give more than it says.",
    effect: "reads",
    input: { a: Schema.String },
    output: { value: Schema.Struct({ a: Plain }) },
  }) {}
  const ExtraImplementation = Extra.implement(
    Effect.succeed(({ a }) => {
      const value = { a, b: "not said" };
      return Effect.succeed({ value });
    }),
  );
  return Effect.gen(function* () {
    const { invoke } = yield* (yield* Catalogue).get("extra");
    // The second one has a secret that an ability before it has hidden.
    for (const a of ["x", "<redacted>"]) {
      expect(yield* invoke({ a })).toEqual({ value: { a } });
    }
  }).pipe(
    Effect.provide(
      Catalogue.layer([ExtraImplementation]).pipe(
        Layer.provide(RunLog.layerNoop),
      ),
    ),
    Effect.runPromise,
  );
});
