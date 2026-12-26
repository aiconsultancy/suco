/* oxlint-disable effecttsgo/unstable-api-usage -- Alchemy runs workflows of effect/workflow, and the Effect version is pinned */
import { expect, test } from "bun:test";
import * as AI from "@alchemy.run/ai";
import {
  type AnyToolClass,
  callTool,
  parametersJsonSchema,
  type ToolHandler,
  type ToolSpec,
} from "@alchemy.run/ai/Tool";
import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
} from "effect";
import { DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow";
import {
  Ability,
  type AbilityClass,
  type AbilityKey,
  SecretMissing,
} from "suco";
import { asTool, runStep, withoutHistory } from "../src/index.ts";

class TooLoud extends Schema.TaggedError<TooLoud>()("TooLoud", {
  limit: Schema.Int,
}) {}

class Greet extends Ability("greet", {
  description: "Greet somebody.",
  effect: "reads",
  input: { name: Schema.NonEmptyString },
  output: { text: Schema.String, at: Schema.DateTimeUtcFromString },
  errors: [TooLoud],
}) {}

class NextDay extends Ability("next-day", {
  description: "Give the next day.",
  effect: "destroys",
  input: { day: Schema.Date },
  output: { day: Schema.Date },
}) {}

class Tally extends Ability("tally", {
  description: "Count the calls.",
  effect: "writes",
  input: { by: Schema.Int },
  output: { total: Schema.Int },
}) {}

class GreetAll extends Ability("greet-all", {
  description: "Greet some people, and count them.",
  effect: "reads",
  input: { names: Schema.Array(Schema.NonEmptyString) },
  output: { total: Schema.Int },
  errors: [TooLoud],
  uses: [Greet, Tally],
}) {}

const AT = "2026-12-24T07:00:00.000Z";
const greetImplementation = Greet.implement(
  Effect.succeed(({ name }) =>
    name === name.toUpperCase()
      ? TooLoud.make({ limit: 1 })
      : Schema.decodeEffect(Schema.DateTimeUtcFromString)(AT).pipe(
          Effect.orDie,
          Effect.map((at) => ({ text: `Hello ${name}`, at })),
        ),
  ),
);
const nextDayImplementation = NextDay.implement(
  Effect.succeed(({ day }) =>
    Effect.succeed({ day: new Date(day.getTime() + 86_400_000) }),
  ),
);
const tallyImplementation = Tally.implement(
  Effect.gen(function* () {
    const total = yield* Ref.make(0);
    return ({ by }) =>
      Ref.updateAndGet(total, (sum) => sum + by).pipe(
        Effect.map((sum) => ({ total: sum })),
      );
  }),
);
const greetAllImplementation = GreetAll.implement(
  Effect.gen(function* () {
    const greet = yield* Greet;
    const tally = yield* Tally;
    return ({ names }) =>
      Effect.forEach(names, (name) => greet({ name })).pipe(
        Effect.andThen(tally({ by: names.length })),
      );
  }),
);

const freshAbilities = () =>
  greetAllImplementation.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        greetImplementation.layer,
        tallyImplementation.layer,
        nextDayImplementation.layer,
      ),
    ),
    Layer.provide(withoutHistory),
  );

const harness = Layer.mergeAll(
  Layer.succeed(AI.ToolCall, { conversationId: "a", callId: "b" }),
  Layer.mock(AI.Sandbox, {}),
  Layer.mock(RuntimeContext, { Type: "test", id: "test", env: {} }),
);

const callAbility = <const Name extends string, I, O, E>(
  ability: AbilityClass<Name, I, O, E>,
  input: unknown,
) =>
  Effect.gen(function* () {
    const tool: AnyToolClass = asTool(ability);
    const build:
      | Effect.Effect<ToolHandler<ToolSpec>, never, AbilityKey<Name>>
      | undefined = tool.impl;
    const run = yield* build ?? Effect.die("The tool has no implementation");
    return yield* callTool(tool.spec, run, input);
  }).pipe(Effect.provide([freshAbilities(), harness]));

test("asTool maps contracts, replay safety, JSON/Date encoding, errors, and invalid input", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { spec, toolName } = asTool(GreetAll);
      expect(toolName).toBe("greet-all");
      expect(spec.description).toBe(
        "Greet some people, and count them. Effect: writes. Can fail with TooLoud.",
      );
      expect(parametersJsonSchema(spec)).toMatchObject({
        type: "object",
        required: ["names"],
        additionalProperties: false,
      });
      expect([
        asTool(Greet).spec.replay,
        asTool(Tally).spec.replay,
        asTool(NextDay).spec.replay,
        asTool(GreetAll).spec.replay,
      ]).toEqual(["safe", "unsafe", "unsafe", "unsafe"]);

      expect(yield* callAbility(Greet, { name: "Ada" })).toMatchObject({
        isError: false,
        structured: { text: "Hello Ada", at: AT },
      });
      expect(yield* callAbility(NextDay, { day: AT })).toMatchObject({
        isError: false,
        structured: { day: "2026-12-25T07:00:00.000Z" },
      });
      expect(
        yield* callAbility(GreetAll, { names: ["Ada", "BOB"] }),
      ).toMatchObject({
        isError: true,
        structured: { _tag: "TooLoud", limit: 1 },
      });
      expect(
        Exit.isFailure(yield* Effect.exit(callAbility(Greet, { name: "" }))),
      ).toBe(true);
      const misspelt = callAbility(Greet, { name: "Ada", louder: true });
      expect(Exit.isFailure(yield* Effect.exit(misspelt))).toBe(true);
    }),
  ));

const Approved = DurableDeferred.make("approved");
const Welcome = Workflow.make("Welcome", {
  payload: { id: Schema.String },
  success: Schema.Array(Schema.Int),
  error: TooLoud,
  idempotencyKey: ({ id }) => id,
});
const Shout = Workflow.make("Shout", {
  payload: { name: Schema.String },
  success: Schema.String,
  error: TooLoud,
  idempotencyKey: ({ name }) => name,
});

test("runStep preserves declared errors, suspends across deferreds, and caches completed steps", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* Shout.execute({ name: "Ada" })).toBe("Hello Ada");
      expect(yield* Effect.flip(Shout.execute({ name: "BOB" }))).toEqual(
        TooLoud.make({ limit: 1 }),
      );

      const id = yield* Welcome.execute({ id: "a" }, { discard: true });
      const suspended = Welcome.poll(id).pipe(
        Effect.map((result) => Option.getOrUndefined(result)?._tag),
      );
      while ((yield* suspended) !== "Suspended") {
        yield* Effect.sleep("5 millis");
      }
      expect(yield* (yield* Tally)({ by: 0 })).toEqual({ total: 1 });

      const token = DurableDeferred.tokenFromExecutionId(Approved, {
        workflow: Welcome,
        executionId: id,
      });
      yield* DurableDeferred.succeed(Approved, { token, value: undefined });
      expect(yield* Welcome.execute({ id: "a" })).toEqual([1, 11, 1]);
      expect(yield* (yield* Tally)({ by: 0 })).toEqual({ total: 11 });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Shout.toLayer(
            Effect.fnUntraced(function* ({ name }) {
              return (yield* runStep("greet", Greet, { name })).text;
            }),
          ),
          Welcome.toLayer(
            Effect.fnUntraced(function* () {
              const first = yield* runStep("count one", Tally, { by: 1 });
              yield* DurableDeferred.await(Approved);
              const second = yield* runStep("count ten", Tally, { by: 10 });
              const same = yield* runStep("count one", Tally, { by: 100 });
              return [first.total, second.total, same.total];
            }),
          ),
        ).pipe(
          Layer.provideMerge(WorkflowEngine.layerMemory),
          Layer.provideMerge(freshAbilities()),
        ),
      ),
      Effect.scoped,
      Effect.timeout("4 seconds"),
    ),
  ));

test("runStep stores a hidden secret in a field that has a pattern rule", () => {
  const Email = Schema.String.check(Schema.isPattern(/^[a-z]+@example.com$/u));
  class NotInvited extends Schema.TaggedError<NotInvited>()("NotInvited", {
    email: Email,
  }) {}
  class Invite extends Ability("invite", {
    description: "Invite a user.",
    effect: "writes",
    input: { fail: Schema.Boolean },
    output: { email: Email },
    errors: [SecretMissing, NotInvited],
    secrets: { INVITE_USER: "the name of a user" },
  }) {}
  const inviteImplementation = Invite.implement(
    Effect.succeed(
      Effect.fnUntraced(function* ({ fail }, { secrets }) {
        const email = `${Redacted.value(yield* secrets.INVITE_USER)}@example.com`;
        return fail ? yield* NotInvited.make({ email }) : { email };
      }),
    ),
  );
  const Invites = Workflow.make("Invites", {
    payload: { id: Schema.String },
    success: Schema.Array(Schema.String),
    idempotencyKey: ({ id }) => id,
  });
  const email = "<redacted>@example.com";
  return Effect.runPromise(
    Invites.execute({ id: "a" }).pipe(
      Effect.map((emails) => {
        expect(emails).toEqual([email, email]);
      }),
      Effect.provide(
        Invites.toLayer(
          Effect.fnUntraced(function* () {
            const done = yield* runStep("one", Invite, { fail: false });
            const refused = yield* Effect.flip(
              runStep("two", Invite, { fail: true }),
            );
            return [
              done.email,
              refused._tag === "NotInvited" ? refused.email : refused._tag,
            ];
          }, Effect.orDie),
        ).pipe(
          Layer.provideMerge(WorkflowEngine.layerMemory),
          Layer.provideMerge(inviteImplementation.layer),
          Layer.provide([
            withoutHistory,
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({ INVITE_USER: "somebody" }),
            ),
          ]),
        ),
      ),
      Effect.scoped,
      Effect.timeout("4 seconds"),
    ),
  );
});
