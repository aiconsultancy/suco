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
import { McpProtocol, McpTest } from "effect/ai";
import { Ability } from "../src/ability/index.ts";
import { mcpTools } from "../src/app/mcp.ts";
import { Catalogue } from "../src/catalogue/index.ts";
import { RunLog } from "../src/runs/index.ts";

class Answer extends Ability("answer", {
  description: "Return the answer. It takes no input.",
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

/** Looks for an ability that its contract does not mention. */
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
      // Before the handler returns its Effect, and while that Effect runs.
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

/** Lends its own abilities to an ability that does not declare them. */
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
    const peek = yield* Peek;
    const seen = yield* peek({});
    return () => Effect.succeed(seen);
  }),
);

const answer = AnswerLive.layer.pipe(Layer.provide(RunLog.layerNoop));

const catalogueOf = (
  ...implementations: Parameters<typeof Catalogue.layer<RunLog>>[0]
) =>
  Catalogue.layer<RunLog>(implementations).pipe(
    Layer.provide(RunLog.layerNoop),
  );

const rejection = (layer: ReturnType<typeof catalogueOf>) =>
  Layer.build(layer).pipe(Effect.scoped, Effect.flip);

test("abilities start after the abilities they use, in any order", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const catalogue = yield* Catalogue;
      const ask = yield* catalogue.get("ask");
      expect(yield* ask.invoke({})).toEqual({ answer: 42 });
    }).pipe(Effect.provide(catalogueOf(AskLive, AnswerLive))),
  ));

test("an ability cannot reach an ability it does not declare", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const hidden = { atStart: false, atCall: false };
      const catalogue = yield* Catalogue;
      const peek = yield* catalogue.get("peek");
      expect(yield* peek.invoke({})).toEqual(hidden);
      expect(yield* peek.invoke({}).pipe(Effect.provide(answer))).toEqual(
        hidden,
      );
      // Relay calls peek while it starts, when Answer is in its own context.
      const relay = yield* catalogue.get("relay");
      expect(yield* relay.invoke({})).toEqual(hidden);
    }).pipe(
      Effect.provide(
        catalogueOf(AnswerLive, PeekLive, RelayLive).pipe(
          Layer.provide(answer),
        ),
      ),
    ),
  ));

test("the catalogue refuses names and dependencies it cannot trust", () =>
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
        description: "A name that is not kebab-case.",
        effect: "reads",
        input: {},
        output: {},
      }) {}
      const ShoutingLive = Shouting.live(
        Effect.succeed(() => Effect.succeed({})),
      );

      expect(
        yield* rejection(catalogueOf(AnswerLive, ImpostorLive)),
      ).toMatchObject({
        ability: "answer",
        reason: "Another ability has this name.",
      });
      expect(
        yield* rejection(catalogueOf(ImpostorLive, AskLive)),
      ).toMatchObject({
        ability: "ask",
      });
      expect(yield* rejection(catalogueOf(AskLive))).toMatchObject({
        ability: "ask",
      });
      expect(yield* rejection(catalogueOf(ShoutingLive))).toMatchObject({
        ability: "Shouting Name",
      });
    }),
  ));

test("another contract with the same name is not the declared ability", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      class Lookalike extends Ability("answer", {
        description: "The same name with a different output.",
        effect: "reads",
        input: {},
        output: { text: Schema.String },
      }) {}
      class Confused extends Ability("confused", {
        description: "Declares one ability and calls the other.",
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
    }),
  ));

test("an ability without input is a valid MCP tool", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* McpTest.makeClient(mcpTools, {
        protocols: [McpProtocol.v2025_11_25],
      });
      const { tools } = yield* client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["answer"]);
      const result = yield* client.callTool({ name: "answer", arguments: {} });
      expect(result.structuredContent).toEqual({ answer: 42 });

      const catalogue = yield* Catalogue;
      const { invoke } = yield* catalogue.get("answer");
      for (const input of [{ extra: 1 }, [], 5]) {
        const error = yield* Effect.flip(invoke(input));
        expect(error._tag).toBe("InvalidAbilityInput");
      }
    }).pipe(Effect.scoped, Effect.provide(catalogueOf(AnswerLive))),
  ));
