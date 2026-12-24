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
} from "../src/ability/index.ts";
import { asTool, runStep, withoutHistory } from "../src/alchemy/index.ts";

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

/** JSON has no dates, so its input and output are different there. */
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
const greetLive = Greet.live(
  Effect.succeed(({ name }) =>
    name === name.toUpperCase()
      ? TooLoud.make({ limit: 1 })
      : Schema.decodeEffect(Schema.DateTimeUtcFromString)(AT).pipe(
          Effect.orDie,
          Effect.map((at) => ({ text: `Hello ${name}`, at })),
        ),
  ),
);
const nextDayLive = NextDay.live(
  Effect.succeed(({ day }) =>
    Effect.succeed({ day: new Date(day.getTime() + 24 * 60 * 60 * 1000) }),
  ),
);
const tallyLive = Tally.live(
  Effect.gen(function* () {
    const total = yield* Ref.make(0);
    return ({ by }) =>
      Ref.updateAndGet(total, (sum) => sum + by).pipe(
        Effect.map((sum) => ({ total: sum })),
      );
  }),
);
const greetAllLive = GreetAll.live(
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
  greetAllLive.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(greetLive.layer, tallyLive.layer, nextDayLive.layer),
    ),
    Layer.provide(withoutHistory),
  );

/** What a harness provides to a tool. These tools use none of it. */
const harness = Layer.mergeAll(
  Layer.succeed(AI.ToolCall, { conversationId: "a", callId: "b" }),
  Layer.mock(AI.Sandbox, {}),
  Layer.mock(RuntimeContext, { Type: "test", id: "test", env: {} }),
);

/** Call the tool of an ability with JSON, as each harness does. */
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

test("an ability is an Alchemy tool with the same contract", () => {
  const { spec, toolName } = asTool(GreetAll);
  expect(toolName).toBe("greet-all");
  expect(spec.description).toBe(
    "Greet some people, and count them. Effect: writes. Can fail with TooLoud.",
  );
  expect(parametersJsonSchema(spec)).toMatchObject({
    type: "object",
    required: ["names"],
  });
});

test("a harness can repeat only a call that reads", () => {
  expect(asTool(Greet).spec.replay).toBe("safe");
  expect(asTool(Tally).spec.replay).toBe("unsafe");
  expect(asTool(NextDay).spec.replay).toBe("unsafe");
  // It uses one that writes.
  expect(asTool(GreetAll).spec.replay).toBe("unsafe");
});

test("a tool gives the result of its ability as JSON", () =>
  Effect.runPromise(
    callAbility(Greet, { name: "Ada" }).pipe(
      Effect.map((result) => {
        expect(result).toMatchObject({
          isError: false,
          structured: { text: "Hello Ada", at: AT },
        });
      }),
    ),
  ));

test("a tool takes and gives a value that JSON does not have", () =>
  Effect.runPromise(
    callAbility(NextDay, { day: AT }).pipe(
      Effect.map((result) => {
        expect(result).toMatchObject({
          isError: false,
          structured: { day: "2026-12-25T07:00:00.000Z" },
        });
      }),
    ),
  ));

test("a tool keeps the tag and the fields of a declared error", () =>
  Effect.runPromise(
    callAbility(GreetAll, { names: ["Ada", "BOB"] }).pipe(
      Effect.map((result) => {
        expect(result).toMatchObject({
          isError: true,
          structured: { _tag: "TooLoud", limit: 1 },
        });
      }),
    ),
  ));

test("a tool refuses input that its ability does not take", () =>
  Effect.runPromise(
    callAbility(Greet, { name: "" }).pipe(
      Effect.exit,
      Effect.map((exit) => {
        expect(Exit.isFailure(exit)).toBe(true);
      }),
    ),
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
const shoutLayer = Shout.toLayer(
  Effect.fnUntraced(function* ({ name }) {
    return (yield* runStep("greet", Greet, { name })).text;
  }),
);

test("a step keeps the tag and the fields of a declared error", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* Shout.execute({ name: "Ada" })).toBe("Hello Ada");
      const error = yield* Effect.flip(Shout.execute({ name: "BOB" }));
      expect(error).toEqual(TooLoud.make({ limit: 1 }));
    }).pipe(
      Effect.provide(
        shoutLayer.pipe(
          Layer.provideMerge(WorkflowEngine.layerMemory),
          Layer.provideMerge(freshAbilities()),
        ),
      ),
      Effect.scoped,
      Effect.timeout("4 seconds"),
    ),
  ));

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
const inviteLive = Invite.live(
  Effect.succeed(
    Effect.fnUntraced(function* ({ fail }, { secrets }) {
      const email = `${Redacted.value(yield* secrets.INVITE_USER)}@example.com`;
      return fail ? yield* NotInvited.make({ email }) : { email };
    }),
  ),
);

test("a step stores a hidden secret in a field that has a rule", () => {
  const Invites = Workflow.make("Invites", {
    payload: { id: Schema.String },
    success: Schema.Array(Schema.String),
    idempotencyKey: ({ id }) => id,
  });
  const invitesLayer = Invites.toLayer(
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
  );
  const email = "<redacted>@example.com";
  return Effect.runPromise(
    Invites.execute({ id: "a" }).pipe(
      Effect.map((emails) => {
        expect(emails).toEqual([email, email]);
      }),
      Effect.provide(
        invitesLayer.pipe(
          Layer.provideMerge(WorkflowEngine.layerMemory),
          Layer.provideMerge(inviteLive.layer),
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

const workflowLayer = Welcome.toLayer(
  Effect.fnUntraced(function* () {
    const first = yield* runStep("count one", Tally, { by: 1 });
    yield* DurableDeferred.await(Approved);
    const second = yield* runStep("count ten", Tally, { by: 10 });
    const same = yield* runStep("count one", Tally, { by: 100 });
    return [first.total, second.total, same.total];
  }),
);

test("a workflow waits between steps, and does not repeat one that ended", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const id = yield* Welcome.execute({ id: "a" }, { discard: true });
      const suspended = Welcome.poll(id).pipe(
        Effect.map((result) => Option.getOrUndefined(result)?._tag),
      );
      while ((yield* suspended) !== "Suspended") {
        yield* Effect.sleep("5 millis");
      }
      // Nothing ran after the wait.
      expect(yield* (yield* Tally)({ by: 0 })).toEqual({ total: 1 });

      const token = DurableDeferred.tokenFromExecutionId(Approved, {
        workflow: Welcome,
        executionId: id,
      });
      yield* DurableDeferred.succeed(Approved, { token, value: undefined });
      // A step with the name of an earlier one gets its result.
      expect(yield* Welcome.execute({ id: "a" })).toEqual([1, 11, 1]);
      expect(yield* (yield* Tally)({ by: 0 })).toEqual({ total: 11 });
    }).pipe(
      Effect.provide(
        workflowLayer.pipe(
          Layer.provideMerge(WorkflowEngine.layerMemory),
          Layer.provideMerge(freshAbilities()),
        ),
      ),
      Effect.scoped,
      Effect.timeout("4 seconds"),
    ),
  ));
