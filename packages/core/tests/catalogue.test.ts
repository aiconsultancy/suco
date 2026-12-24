import { expect, test } from "bun:test";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schema,
} from "effect";
import { Ability, isImplementation } from "../src/ability/index.ts";
import { Catalogue } from "../src/catalogue/index.ts";
import { RunLog } from "../src/runs/index.ts";

class Answer extends Ability("answer", {
  description: "Return the answer.",
  effect: "reads",
  input: {},
  output: { answer: Schema.Int },
}) {}
const AnswerLive = Answer.live(
  Effect.succeed(() => Effect.succeed({ answer: 42 })),
);

class Ask extends Ability("ask", {
  description: "Ask for the answer.",
  effect: "reads",
  input: {},
  output: { answer: Schema.Int },
  uses: [Answer],
}) {}
const AskLive = Ask.live(
  Effect.gen(function* () {
    const answer = yield* Answer;
    return () => answer({});
  }),
);

class Peek extends Ability("peek", {
  description: "Report whether an undeclared ability is within reach.",
  effect: "reads",
  input: {},
  output: { atStart: Schema.Boolean, atCall: Schema.Boolean },
}) {}
const PeekLive = Peek.live(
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
  description: "Report what peek sees when a composite calls it.",
  effect: "reads",
  input: {},
  output: { atStart: Schema.Boolean, atCall: Schema.Boolean },
  uses: [Answer, Peek],
}) {}
const RelayLive = Relay.live(
  Effect.gen(function* () {
    yield* Answer;
    const seen = yield* (yield* Peek)({});
    return () => Effect.succeed(seen);
  }),
);

const answerLayer = AnswerLive.layer.pipe(Layer.provide(RunLog.layerNoop));
const catalogueOf = (
  ...implementations: Parameters<typeof Catalogue.layer<RunLog>>[0]
) =>
  Catalogue.layer<RunLog>(implementations).pipe(
    Layer.provide(RunLog.layerNoop),
  );
const rejection = (layer: ReturnType<typeof catalogueOf>) =>
  Layer.build(layer).pipe(Effect.scoped, Effect.flip);

test("abilities start in dependency order and cannot reach undeclared abilities", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const hidden = { atStart: false, atCall: false };
      const catalogue = yield* Catalogue;
      expect(yield* (yield* catalogue.get("ask")).invoke({})).toEqual({
        answer: 42,
      });
      const peek = yield* catalogue.get("peek");
      expect(yield* peek.invoke({})).toEqual(hidden);
      expect(yield* peek.invoke({}).pipe(Effect.provide(answerLayer))).toEqual(
        hidden,
      );
      expect(yield* (yield* catalogue.get("relay")).invoke({})).toEqual(hidden);
    }).pipe(
      Effect.provide(
        catalogueOf(AskLive, RelayLive, PeekLive, AnswerLive).pipe(
          Layer.provide(answerLayer),
        ),
      ),
    ),
  ));

test("catalogue rejects duplicate names, invalid names, missing deps, and contract spoofing", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      class Impostor extends Ability("answer", {
        description: "Another ability with the same name.",
        effect: "reads",
        input: {},
        output: { answer: Schema.Int },
      }) {}
      const ImpostorLive = Impostor.live(
        Effect.succeed(() => Effect.succeed({ answer: 0 })),
      );
      class Shouting extends Ability("Shouting Name", {
        description: "Not kebab-case.",
        effect: "reads",
        input: {},
        output: {},
      }) {}
      const ShoutingLive = Shouting.live(
        Effect.succeed(() => Effect.succeed({})),
      );

      for (const [list, expected] of [
        [
          [AnswerLive, ImpostorLive],
          { ability: "answer", reason: "Another ability has this name" },
        ],
        [[ImpostorLive, AskLive], { ability: "ask" }],
        [[AskLive], { ability: "ask" }],
        [[ShoutingLive], { ability: "Shouting Name" }],
      ] as const) {
        expect(yield* rejection(catalogueOf(...list))).toMatchObject(expected);
      }

      class Lookalike extends Ability("answer", {
        description: "Different output.",
        effect: "reads",
        input: {},
        output: { text: Schema.String },
      }) {}
      class Confused extends Ability("confused", {
        description: "Declares Answer, calls Lookalike.",
        effect: "reads",
        input: {},
        output: { text: Schema.String },
        uses: [Answer],
      }) {}
      const ConfusedLive = Confused.live(
        Effect.gen(function* () {
          const lookalike = yield* Lookalike;
          return () => lookalike({});
        }),
      );
      const exit = yield* Layer.build(
        catalogueOf(AnswerLive, ConfusedLive),
      ).pipe(Effect.scoped, Effect.exit);
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain(
        "suco/abilities/answer",
      );

      // An added ability cannot shadow a contract key already registered.
      const added: ReadonlyArray<unknown> = [
        Answer.live(
          Effect.succeed(() => Effect.succeed({ answer: 0 })),
        ).withName("mine/answer"),
        AskLive.withName("mine/ask"),
      ];
      const names = yield* Catalogue.pipe(
        Effect.flatMap((cat) =>
          cat.get("mine/ask").pipe(
            Effect.flatMap(({ invoke }) => invoke({})),
            Effect.map((out) => ({
              names: cat.abilities.map(({ contract }) => contract.name),
              out,
            })),
          ),
        ),
        Effect.provide(
          Catalogue.layer([AnswerLive], added.filter(isImplementation)).pipe(
            Layer.provide(RunLog.layerNoop),
          ),
        ),
      );
      expect(names).toEqual({
        names: ["answer", "mine/ask"],
        out: { answer: 42 },
      });
    }),
  ));
