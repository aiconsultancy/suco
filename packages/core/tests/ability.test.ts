import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  Cause,
  Config,
  ConfigProvider,
  Context,
  Effect,
  Exit,
  Fiber,
  Function,
  Layer,
  Option,
  Schema,
} from "effect";
import {
  Ability,
  isImplementation,
  Provider,
  StateUnavailable,
} from "../src/ability/index.ts";
import { Catalogue } from "../src/catalogue/index.ts";
import { RunLog } from "../src/runs/index.ts";

class Answer extends Ability("answer", {
  description: "Return the answer.",
  effect: "reads",
  input: {},
  output: { answer: Schema.Int },
}) {}
const AnswerImplementation = Answer.implement(
  Effect.succeed(() => Effect.succeed({ answer: 42 })),
);

class Ask extends Ability("ask", {
  description: "Ask for the answer.",
  effect: "reads",
  input: {},
  output: { answer: Schema.Int },
  uses: [Answer],
}) {}
const AskImplementation = Ask.implement(
  Effect.gen(function* () {
    const answer = yield* Answer;
    return () => answer({});
  }),
);

class Write extends Ability("write", {
  description: "Write a value.",
  effect: "writes",
  input: { value: Schema.Int },
  output: { value: Schema.Int },
}) {}

class Peek extends Ability("peek", {
  description: "Check whether an undeclared ability is reachable.",
  effect: "reads",
  input: {},
  output: { atStart: Schema.Boolean, atCall: Schema.Boolean },
}) {}
const PeekImplementation = Peek.implement(
  Effect.gen(function* () {
    const atStart = Option.isSome(yield* Effect.serviceOption(Answer));
    return () => {
      const early = Option.fromUndefinedOr(Fiber.getCurrent()).pipe(
        Option.flatMap(({ context }) => Context.getOption(context, Answer)),
      );
      return Effect.serviceOption(Answer).pipe(
        Effect.map((found) => ({
          atStart,
          atCall: Option.isSome(early) || Option.isSome(found),
        })),
      );
    };
  }),
);

class Relay extends Ability("relay", {
  description: "Call Peek while holding Answer.",
  effect: "reads",
  input: {},
  output: { atStart: Schema.Boolean, atCall: Schema.Boolean },
  uses: [Answer, Peek],
}) {}
const RelayImplementation = Relay.implement(
  Effect.gen(function* () {
    yield* Answer;
    const seen = yield* (yield* Peek)({});
    return () => Effect.succeed(seen);
  }),
);

const catalogueOf = (...impls: Parameters<typeof Catalogue.layer<RunLog>>[0]) =>
  Catalogue.layer<RunLog>(impls).pipe(Layer.provide(RunLog.layerNoop));

test("contracts enforce severity, runtime schemas, compile-time uses/state, and unique keys", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      class Stateful extends Ability("stateful", {
        description: "Has state.",
        effect: "reads",
        input: {},
        output: {},
        errors: [StateUnavailable],
        state: { fields: { n: Schema.Int }, initial: { n: 0 } },
      }) {}
      class Composite extends Ability("composite", {
        description: "Uses Write.",
        effect: "reads",
        input: { value: Schema.Int },
        output: { value: Schema.Int },
        uses: [Write],
      }) {}
      expect([Stateful.contract.effect, Composite.contract.effect]).toEqual([
        "writes",
        "writes",
      ]);

      // Runtime input, output, and error contract violations become defects.
      const writeLayer = Write.implement(
        Effect.succeed(({ value }) => Effect.succeed({ value: value + 0.5 })),
      ).layer.pipe(Layer.provide(RunLog.layerNoop));
      const badIn = yield* Write.pipe(
        Effect.flatMap((fn) => fn({ value: 0.5 })),
        Effect.provide(writeLayer),
        Effect.exit,
      );
      const badOut = yield* Write.pipe(
        Effect.flatMap((fn) => fn({ value: 1 })),
        Effect.provide(writeLayer),
        Effect.exit,
      );
      expect(Exit.isFailure(badIn) && Cause.hasDies(badIn.cause)).toBe(true);
      expect(Exit.isFailure(badOut) && Cause.hasDies(badOut.cause)).toBe(true);

      class Rejected extends Schema.TaggedError<Rejected>()("Rejected", {
        code: Schema.Int,
      }) {}
      class Lookalike extends Schema.TaggedError<Lookalike>()("Rejected", {
        code: Schema.Number,
      }) {}
      class Reject extends Ability("reject", {
        description: "Fails outside contract.",
        effect: "reads",
        input: {},
        output: {},
        errors: [Rejected],
      }) {}
      const badErr = yield* Reject.pipe(
        Effect.flatMap((fn) => fn({})),
        Effect.provide(
          Reject.implement(
            Effect.succeed(() => Lookalike.make({ code: 0.5 })),
          ).layer.pipe(Layer.provide(RunLog.layerNoop)),
        ),
        Effect.exit,
      );
      expect(
        Exit.isFailure(badErr) && Cause.squash(badErr.cause),
      ).toMatchObject({ _tag: "AbilityContractViolation", part: "error" });

      // Compile-time checks: undeclared use, unused use, stateless handler with state arg.
      const callBoth = Effect.gen(function* () {
        yield* Answer;
        yield* Write;
        return () => Effect.succeed({ answer: 1 });
      });
      class OwnSuco extends Ability("own-suco", {
        description: "Takes the field of Suco.",
        effect: "reads",
        // @ts-expect-error -- Suco takes _suco for itself
        input: { _suco: Schema.String },
        output: {},
      }) {}
      expect(OwnSuco.contract.name).toBe("own-suco");
      // @ts-expect-error -- Write is missing from uses
      expect(Ask.implement(callBoth)).toBeDefined();
      const noUse = Effect.succeed(() => Effect.succeed({ answer: 1 }));
      const withState = Effect.succeed((_: object, _s: unknown) =>
        Effect.succeed({ answer: 1 }),
      );
      // @ts-expect-error -- Answer is declared in uses but not yielded
      expect(Ask.implement(noUse)).toBeDefined();
      // @ts-expect-error -- Answer declares no state
      expect(Answer.implement(withState)).toBeDefined();

      // Two copies of Suco in one process assign distinct contract keys.
      const script = `const k=[];for(const c of["","?copy"]){const{Ability}=await import("./src/ability/service.ts"+c);k.push(Ability("g",{description:"",effect:"reads",input:{},output:{}}).contract.key);}console.log(new Set(k).size);`;
      const { stdout } = Bun.spawnSync([process.execPath, "-e", script], {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
      });
      expect(stdout.toString().trim()).toBe("2");
    }),
  ));

test("catalogue isolates undeclared abilities and rejects bad names, deps, and spoofing", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const answerLayer = AnswerImplementation.layer.pipe(
        Layer.provide(RunLog.layerNoop),
      );
      const hidden = { atStart: false, atCall: false };
      yield* Effect.gen(function* () {
        const cat = yield* Catalogue;
        const peek = yield* cat.get("peek");
        expect(yield* peek.invoke({})).toEqual(hidden);
        expect(
          yield* peek.invoke({}).pipe(Effect.provide(answerLayer)),
        ).toEqual(hidden);
        expect(yield* (yield* cat.get("relay")).invoke({})).toEqual(hidden);
      }).pipe(
        Effect.provide(
          catalogueOf(
            AnswerImplementation,
            PeekImplementation,
            RelayImplementation,
          ).pipe(Layer.provide(answerLayer)),
        ),
      );

      class Impostor extends Ability("answer", {
        description: "Duplicate name.",
        effect: "reads",
        input: {},
        output: { answer: Schema.Int },
      }) {}
      const ImpostorImplementation = Impostor.implement(
        Effect.succeed(() => Effect.succeed({ answer: 0 })),
      );
      class Shouting extends Ability("Bad Name", {
        description: "Not kebab-case.",
        effect: "reads",
        input: {},
        output: {},
      }) {}
      const ShoutingImplementation = Shouting.implement(
        Effect.succeed(() => Effect.succeed({})),
      );

      for (const [list, ability] of [
        [[AnswerImplementation, ImpostorImplementation], "answer"],
        [[ImpostorImplementation, AskImplementation], "ask"],
        [[AskImplementation], "ask"],
        [[ShoutingImplementation], "Bad Name"],
        [[AnswerImplementation.withName("code")], "code"],
      ] as const) {
        const err = yield* Layer.build(catalogueOf(...list)).pipe(
          Effect.scoped,
          Effect.flip,
        );
        expect(err).toMatchObject({ ability });
      }

      // Same-name contract with different key is not satisfied by AnswerImplementation.
      class Confused extends Ability("confused", {
        description: "Declares Answer, calls Impostor.",
        effect: "reads",
        input: {},
        output: { answer: Schema.Int },
        uses: [Answer],
      }) {}
      const exit = yield* Layer.build(
        catalogueOf(
          AnswerImplementation,
          Confused.implement(
            Effect.gen(function* () {
              const imp = yield* Impostor;
              return () => imp({});
            }),
          ),
        ),
      ).pipe(Effect.scoped, Effect.exit);
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain(
        "suco/abilities/answer",
      );

      // Optional ability cannot shadow a built-in contract key.
      const added: ReadonlyArray<unknown> = [
        Answer.implement(
          Effect.succeed(() => Effect.succeed({ answer: 0 })),
        ).withName("mine/answer"),
        AskImplementation.withName("mine/ask"),
      ];
      yield* Effect.gen(function* () {
        const cat = yield* Catalogue;
        expect(cat.abilities.map(({ contract }) => contract.name)).toEqual([
          "answer",
          "mine/ask",
        ]);
        expect(yield* (yield* cat.get("mine/ask")).invoke({})).toEqual({
          answer: 42,
        });
      }).pipe(
        Effect.provide(
          Catalogue.layer(
            [AnswerImplementation],
            added.filter(isImplementation),
          ).pipe(Layer.provide(RunLog.layerNoop)),
        ),
      );
    }),
  ));

test("one that is only for others is not in the catalogue, whatever its name is", () => {
  class Other extends Ability("other", {
    description: "Return another answer.",
    effect: "reads",
    input: {},
    output: { answer: Schema.Int },
  }) {}
  class AskOther extends Ability("ask-other", {
    description: "Ask for the other answer.",
    effect: "reads",
    input: {},
    output: { answer: Schema.Int },
    uses: [Other],
  }) {}
  const OtherImplementation = Other.implement(
    Effect.succeed(() => Effect.succeed({ answer: 1 })),
  );
  const AskOtherImplementation = AskOther.implement(
    Effect.map(Other, (other) => () => other({})),
  );
  const answersWith = (name: string) =>
    Effect.gen(function* () {
      const { abilities, get, search } = yield* Catalogue;
      if (name !== "answer") {
        expect(search("another answer")).toEqual([]);
        expect(yield* Effect.flip(get("other"))).toMatchObject({
          available: ["answer", "ask-other"],
        });
        // A person can still look at it, and clear what it keeps.
        expect((yield* get(name)).contract.name).toBe(name);
      }
      return yield* Effect.forEach(abilities, ({ contract, invoke }) =>
        Effect.map(invoke({}), (output) => [contract.name, output]),
      );
    }).pipe(
      Effect.provide(
        Catalogue.layer<RunLog>(
          [],
          [
            AskOtherImplementation,
            AnswerImplementation,
            OtherImplementation.withName(name),
          ],
        ).pipe(Layer.provide(RunLog.layerNoop)),
      ),
    );
  return Effect.gen(function* () {
    expect(yield* answersWith("other (hidden)")).toEqual([
      ["answer", { answer: 42 }],
      ["ask-other", { answer: 1 }],
    ]);
    // With the name of another one, it does not start, and the other one stays.
    expect(yield* answersWith("answer")).toEqual([["answer", { answer: 42 }]]);
  }).pipe(Effect.runPromise);
});

test("providers share clients internally, preserve them on rename, and isolate configs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      class Client extends Context.Service<Client, { readonly n: number }>()(
        "suco/tests/Client",
      ) {}
      const about = {
        description: "Read client.",
        effect: "reads",
        input: {},
        output: { n: Schema.NullOr(Schema.Int) },
      } as const;
      class A extends Ability("a", about) {}
      class B extends Ability("b", about) {}
      class Out extends Ability("out", about) {}

      const readClient = Effect.gen(function* () {
        const { n } = yield* Client;
        return () => Effect.succeed({ n });
      });
      const AImplementation = A.implement(readClient);
      const BImplementation = B.implement(readClient);
      const OutImplementation = Out.implement(
        Effect.gen(function* () {
          const atStart = yield* Effect.serviceOption(Client);
          return () =>
            Effect.serviceOption(Client).pipe(
              Effect.map((atCall) => ({
                n: Option.orElse(atStart, () => atCall).pipe(
                  Option.map((c) => c.n),
                  Option.getOrNull,
                ),
              })),
            );
        }),
      );
      const call = (name: string) =>
        Catalogue.pipe(
          Effect.flatMap((c) => c.get(name)),
          Effect.flatMap(({ invoke }) => invoke({})),
        );

      let made = 0;
      const shared = Provider("p", {
        abilities: [AImplementation, BImplementation],
        clients: Layer.effect(
          Client,
          Effect.sync(() => ({ n: ++made })),
        ),
      });
      yield* Effect.gen(function* () {
        expect(yield* call("a")).toEqual({ n: 1 });
        expect(yield* call("b")).toEqual({ n: 1 });
        expect(yield* call("out")).toEqual({ n: null });
      }).pipe(
        Effect.provide(catalogueOf(...shared.abilities, OutImplementation)),
      );

      const renamed: ReadonlyArray<unknown> = shared.abilities.map((x) =>
        x.withName(`u/${x.contract.name}`),
      );
      expect(
        yield* call("u/b").pipe(
          Effect.provide(
            Catalogue.layer<never>([], renamed.filter(isImplementation)).pipe(
              Layer.provide(RunLog.layerNoop),
            ),
          ),
        ),
      ).toEqual({ n: 2 });

      const settingsClient = Layer.effect(
        Client,
        Config.Int("N").pipe(
          Effect.orDie,
          Effect.map((v) => ({ n: v })),
        ),
      );
      const withNum = (n: number) =>
        settingsClient.pipe(
          Layer.provide(
            ConfigProvider.layer(ConfigProvider.fromUnknown({ N: n })),
          ),
        );
      yield* Effect.gen(function* () {
        expect(yield* call("a")).toEqual({ n: 1 });
        expect(yield* call("b")).toEqual({ n: 2 });
      }).pipe(
        Effect.provide(
          catalogueOf(
            ...Provider("p1", {
              abilities: [AImplementation],
              clients: withNum(1),
            }).abilities,
            ...Provider("p2", {
              abilities: [BImplementation],
              clients: withNum(2),
            }).abilities,
          ),
        ),
      );
    }),
  ));

test("an ability gets each field of its input, also of a later member of a union", () => {
  const Point = Schema.Struct({ x: Schema.Int });
  const Place = Schema.Struct({ x: Schema.Int, y: Schema.Int });
  class Show extends Ability("show", {
    description: "Made for a test.",
    effect: "reads",
    input: { at: Schema.Union([Point, Place]) },
    output: { fields: Schema.Array(Schema.String) },
  }) {}
  const ShowImplementation = Show.implement(
    Effect.succeed(({ at }) => Effect.succeed({ fields: Object.keys(at) })),
  );
  return Effect.gen(function* () {
    const { invoke } = yield* (yield* Catalogue).get("show");
    expect(yield* invoke({ at: { x: 1, y: 2 } })).toEqual({
      fields: ["x", "y"],
    });
    expect(yield* Effect.flip(invoke({ at: { x: 1, z: 2 } }))).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }).pipe(
    Effect.provide(
      Catalogue.layer([ShowImplementation]).pipe(
        Layer.provide(RunLog.layerNoop),
      ),
    ),
    Effect.runPromise,
  );
});

test("code that gives no effect ends only its own call, and an interrupt still reaches it", () => {
  class Broken extends Ability("broken", {
    description: "Made for a test.",
    effect: "reads",
    input: { waits: Schema.Boolean },
    output: {},
  }) {}
  const ended: Array<string> = [];
  const notAnEffect: Effect.Effect<Record<string, never>> = Function.cast(5);
  const notABuild = Effect.flatMap(
    Effect.succeed(6),
    Function.cast<
      number,
      Effect.Effect<() => Effect.Effect<Record<string, never>>>
    >,
  );
  const BrokenImplementation = Broken.implement(
    Effect.succeed(({ waits }) =>
      waits
        ? Effect.never.pipe(
            Effect.onInterrupt(() => Effect.sync(() => ended.push("stopped"))),
          )
        : notAnEffect,
    ),
  );
  const log = Layer.succeed(RunLog, {
    record: (_, run) =>
      Effect.onExit(run, ({ _tag }) => Effect.sync(() => ended.push(_tag))),
    recent: () => Effect.succeed([]),
  });
  return Effect.gen(function* () {
    const broken = yield* Broken;
    const exit = yield* Effect.exit(broken({ waits: false }));
    expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain(
      "Not a valid effect: 5",
    );
    const start = Broken.implement(notABuild).layer.pipe(
      Layer.provide(log),
      Layer.build,
      Effect.scoped,
    );
    const started = yield* Effect.exit(start);
    expect(Exit.isFailure(started) && Cause.pretty(started.cause)).toContain(
      "Not a valid effect: 6",
    );
    yield* broken({ waits: true }).pipe(Effect.timeoutOption("10 millis"));
    expect(ended).toEqual(["Failure", "stopped", "Failure"]);
  }).pipe(
    Effect.provide(BrokenImplementation.layer.pipe(Layer.provide(log))),
    Effect.runPromise,
  );
});
