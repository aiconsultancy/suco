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

test("composites call sub-abilities, inherit effect severity, and invoke over JSON", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(Double.contract.effect).toBe("reads");
      expect(DoubleTotal.contract.effect).toBe("writes");

      const ability = yield* DoubleTotal;
      expect(yield* ability({ value: 2 })).toEqual({ total: 4 });
      expect(yield* ability({ value: 3 })).toEqual({ total: 10 });

      const bound = yield* DoubleTotal.live(doubleTotal).bound;
      expect(yield* bound.invoke({ value: 2 })).toEqual({ total: 14 });
      expect((yield* Effect.flip(bound.invoke({ value: "2" })))._tag).toBe(
        "InvalidAbilityInput",
      );
      expect(yield* Effect.flip(bound.invoke({ value: 11 }))).toMatchObject({
        _tag: "AbilityFailed",
        ability: "double-total",
        error: { _tag: "OutOfRange", limit: 10 },
      });
    }).pipe(Effect.provide(freshLayer())),
  ));

test("input, output, and error contract violations become defects", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const badInput = yield* Effect.exit((yield* Double)({ value: 0.5 }));
      expect(Exit.isFailure(badInput) && Cause.hasDies(badInput.cause)).toBe(
        true,
      );

      const badOutputLayer = Double.live(
        Effect.succeed(() => Effect.succeed({ value: 0.5 })),
      ).layer.pipe(Layer.provide(RunLog.layerNoop));
      const badOutput = yield* Double.pipe(
        Effect.flatMap((fn) => fn({ value: 1 })),
        Effect.provide(badOutputLayer),
        Effect.exit,
      );
      expect(Exit.isFailure(badOutput) && Cause.hasDies(badOutput.cause)).toBe(
        true,
      );

      class Rejected extends Schema.TaggedError<Rejected>()("Rejected", {
        code: Schema.Int,
      }) {}
      class Lookalike extends Schema.TaggedError<Lookalike>()("Rejected", {
        code: Schema.Number,
      }) {}
      class Reject extends Ability("reject", {
        description: "Fail with an error outside its contract.",
        effect: "reads",
        input: {},
        output: {},
        errors: [Rejected],
      }) {}
      const badError = yield* Reject.pipe(
        Effect.flatMap((fn) => fn({})),
        Effect.provide(
          Reject.live(
            Effect.succeed(() => Lookalike.make({ code: 0.5 })),
          ).layer.pipe(Layer.provide(RunLog.layerNoop)),
        ),
        Effect.exit,
      );
      expect(
        Exit.isFailure(badError) && Cause.squash(badError.cause),
      ).toMatchObject({
        _tag: "AbilityContractViolation",
        part: "error",
      });
    }).pipe(Effect.provide(freshLayer())),
  ));

test("uses matches called sub-abilities at compile time and copies get distinct keys", () => {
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
