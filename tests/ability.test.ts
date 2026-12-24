import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Cause, Effect, Exit, Layer, Ref, Schema } from "effect";
import { Ability } from "../src/ability/index.ts";
import { RunLog } from "../src/runs/index.ts";

class OutOfRange extends Schema.TaggedError<OutOfRange>()("OutOfRange", {
  limit: Schema.Number,
}) {}

class Double extends Ability("double", {
  description: "Double a number up to 10.",
  effect: "reads",
  input: { value: Schema.Int },
  output: { value: Schema.Int },
  errors: [OutOfRange],
}) {}

class Total extends Ability("total", {
  description: "Add to a running total.",
  effect: "writes",
  input: { value: Schema.Int },
  output: { total: Schema.Int },
}) {}

class DoubleTotal extends Ability("double-total", {
  description: "Double a number, then add it to the running total.",
  effect: "reads",
  input: { value: Schema.Int },
  output: { total: Schema.Int },
  errors: [OutOfRange],
  uses: [Double, Total],
}) {}

const DoubleLive = Double.live(
  Effect.succeed(({ value }) =>
    value > 10
      ? OutOfRange.make({ limit: 10 })
      : Effect.succeed({ value: value * 2 }),
  ),
);

const TotalLive = Total.live(
  Effect.gen(function* () {
    const state = yield* Ref.make(0);
    return ({ value }) =>
      Ref.updateAndGet(state, (total) => total + value).pipe(
        Effect.map((total) => ({ total })),
      );
  }),
);

const doubleTotal = Effect.gen(function* () {
  const double = yield* Double;
  const total = yield* Total;
  return ({ value }: { readonly value: number }) =>
    double({ value }).pipe(Effect.flatMap(total));
});

const freshLayer = () =>
  DoubleTotal.live(doubleTotal).layer.pipe(
    Layer.provideMerge(Layer.mergeAll(DoubleLive.layer, TotalLive.layer)),
    Layer.provide(RunLog.layerNoop),
  );

test("a composite calls its sub-abilities, and an ability keeps its state", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ability = yield* DoubleTotal;
      expect(yield* ability({ value: 2 })).toEqual({ total: 4 });
      expect(yield* ability({ value: 3 })).toEqual({ total: 10 });
    }).pipe(Effect.provide(freshLayer())),
  ));

test("a composite is at least as severe as the abilities it uses", () => {
  expect(Double.contract.effect).toBe("reads");
  expect(DoubleTotal.contract.effect).toBe("writes");
});

test("a bound ability takes and returns JSON", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ability = yield* DoubleTotal.live(doubleTotal).bound;
      expect(yield* ability.invoke({ value: 2 })).toEqual({ total: 4 });

      const invalid = yield* Effect.flip(ability.invoke({ value: "2" }));
      expect(invalid._tag).toBe("InvalidAbilityInput");

      const failed = yield* Effect.flip(ability.invoke({ value: 11 }));
      expect(failed).toMatchObject({
        _tag: "AbilityFailed",
        ability: "double-total",
        error: { _tag: "OutOfRange", limit: 10 },
      });
    }).pipe(Effect.provide(freshLayer())),
  ));

test("breaking a contract in code is a defect", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ability = yield* Double;
      const badInput = yield* Effect.exit(ability({ value: 0.5 }));
      expect(Exit.isFailure(badInput) && Cause.hasDies(badInput.cause)).toBe(
        true,
      );

      const badLayer = Double.live(
        Effect.succeed(() => Effect.succeed({ value: 0.5 })),
      ).layer.pipe(Layer.provide(RunLog.layerNoop));
      const badOutput = yield* Effect.gen(function* () {
        const broken = yield* Double;
        return yield* broken({ value: 1 });
      }).pipe(Effect.provide(badLayer), Effect.exit);
      expect(Exit.isFailure(badOutput) && Cause.hasDies(badOutput.cause)).toBe(
        true,
      );
    }).pipe(Effect.provide(freshLayer())),
  ));

test("an error outside the contract is a defect of the ability", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      class Rejected extends Schema.TaggedError<Rejected>()("Rejected", {
        code: Schema.Int,
      }) {}
      /** The same tag and shape for the compiler, but it allows fractions. */
      class Lookalike extends Schema.TaggedError<Lookalike>()("Rejected", {
        code: Schema.Number,
      }) {}
      class Reject extends Ability("reject", {
        description: "Fail with an error that the contract does not declare.",
        effect: "reads",
        input: {},
        output: {},
        errors: [Rejected],
      }) {}
      const layer = Reject.live(
        Effect.succeed(() => Lookalike.make({ code: 0.5 })),
      ).layer.pipe(Layer.provide(RunLog.layerNoop));

      const exit = yield* Effect.gen(function* () {
        const reject = yield* Reject;
        return yield* reject({});
      }).pipe(Effect.provide(layer), Effect.exit);
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
        _tag: "AbilityContractViolation",
        part: "error",
      });
    }),
  ));

test("`uses` must match the sub-abilities an implementation calls", () => {
  class Undeclared extends Ability("undeclared", {
    description: "Calls Double and Total but declares only Double.",
    effect: "reads",
    input: { value: Schema.Int },
    output: { total: Schema.Int },
    errors: [OutOfRange],
    uses: [Double],
  }) {}
  class Unused extends Ability("unused", {
    description: "Declares Double but calls nothing.",
    effect: "reads",
    input: { value: Schema.Int },
    output: { value: Schema.Int },
    uses: [Double],
  }) {}

  // @ts-expect-error -- `total` is missing from `uses`
  expect(Undeclared.live(doubleTotal)).toBeDefined();
  // @ts-expect-error -- `double` is declared but never called
  expect(Unused.live(Effect.succeed(Effect.succeed))).toBeDefined();
});

test("two copies of Suco in one program do not mix their abilities", () => {
  // Each copy is a module of its own, as in two folders of `node_modules`.
  const script = `
    const keys = [];
    for (const copy of ["", "?copy"]) {
      const { Ability } = await import("./src/ability/service.ts" + copy);
      const about = { description: "", effect: "reads", input: {}, output: {} };
      keys.push(Ability("greet", about).contract.key);
    }
    console.log(new Set(keys).size);
  `;
  const { stdout } = Bun.spawnSync([process.execPath, "-e", script], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
  });
  expect(stdout.toString().trim()).toBe("2");
});
