import { expect, test } from "bun:test";
import {
  ConfigProvider,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import {
  Ability,
  keptResults,
  SecretMissing,
  StateUnavailable,
} from "../src/ability/index.ts";
import { RunLog } from "../src/runs/index.ts";
import { memoryStatesLayer } from "../src/state/index.ts";

const TOKEN = "not-a-real-one";

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
  tried: Schema.DateTimeUtcFromString,
}) {}

/** Its output and its error have whatever `text` says, with the token in it. */
class Send extends Ability("send", {
  description: "Send a text.",
  effect: "writes",
  input: { text: Schema.String, fail: Schema.Boolean },
  output: { sent: Schema.Record(Schema.String, Schema.Array(Schema.String)) },
  errors: [SecretMissing, Refused],
  secrets: { SEND_TOKEN: "a token of the text service" },
}) {}

const AT = "2026-12-24T07:00:00.000Z";
const SendLive = Send.live(
  Effect.succeed(
    Effect.fnUntraced(function* ({ text, fail }, { secrets }) {
      const token = Redacted.value(yield* secrets.SEND_TOKEN);
      const all = text.replaceAll("TOKEN", token);
      if (fail) {
        const tried = yield* Schema.decodeEffect(Schema.DateTimeUtcFromString)(
          AT,
        ).pipe(Effect.orDie);
        return yield* Refused.make({ reason: all, tried });
      }
      return { sent: { [all]: ["first", all] } };
    }),
  ),
);

class Tell extends Ability("tell", {
  description: "Send a text to all.",
  effect: "reads",
  input: { text: Schema.String },
  output: { sent: Schema.String },
  errors: [SecretMissing, Refused],
  uses: [Send],
  keepResults: 1,
  secrets: { TELL_LIST: "the address of the list" },
}) {}

const TellLive = Tell.live(
  Effect.gen(function* () {
    const send = yield* Send;
    return Effect.fnUntraced(function* ({ text }) {
      const { sent } = yield* send({ text, fail: false });
      return { sent: Object.keys(sent).join() };
    });
  }),
);

/** It has state too, and it works without its secret. */
class Count extends Ability("count", {
  description: "Count, with a name if there is one.",
  effect: "writes",
  input: {},
  output: { total: Schema.Int, named: Schema.Boolean },
  errors: [StateUnavailable],
  state: { fields: { total: Schema.Int }, initial: { total: 0 } },
  secrets: { COUNT_NAME: "a name" },
}) {}

const CountLive = Count.live(
  Effect.succeed(
    Effect.fnUntraced(function* (_, { modify, secrets }) {
      const name = yield* Effect.option(secrets.COUNT_NAME);
      const total = yield* modify((state) => {
        const next = state.total + 1;
        return [next, { total: next }];
      });
      return { total, named: Option.isSome(name) };
    }),
  ),
);

const withSecrets = (secrets: Readonly<Record<string, string>>) =>
  TellLive.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(SendLive.layer, CountLive.layer)),
    Layer.provideMerge(memoryStatesLayer),
    Layer.provide([
      RunLog.layerNoop,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: secrets })),
    ]),
  );

test("a contract has the secrets of its ability and of those that it uses", () => {
  expect(Send.contract.secrets).toEqual({
    SEND_TOKEN: "a token of the text service",
  });
  expect(Tell.contract.secrets).toEqual({
    SEND_TOKEN: "a token of the text service",
    TELL_LIST: "the address of the list",
  });
});

test("an ability without its secret starts, and says what it needs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const tell = yield* Tell;
      expect(yield* Effect.flip(tell({ text: "hi" }))).toEqual(
        SecretMissing.make({
          secret: "SEND_TOKEN",
          reason: "SEND_TOKEN is not set. It is a token of the text service",
        }),
      );
      const count = yield* Count;
      expect(yield* count({})).toEqual({ total: 1, named: false });
    }).pipe(Effect.provide(withSecrets({}))),
  ));

test("an empty secret is not set", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const send = yield* Send;
      const error = yield* Effect.flip(send({ text: "hi", fail: false }));
      expect(error._tag).toBe("SecretMissing");
    }).pipe(Effect.provide(withSecrets({ SEND_TOKEN: "" }))),
  ));

test("the value of a secret is not in a result or an error", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const send = yield* Send;
      const url = "https://host/botTOKEN/TOKEN";
      const hidden = "https://host/bot<redacted>/<redacted>";
      expect(yield* send({ text: url, fail: false })).toEqual({
        sent: { [hidden]: ["first", hidden] },
      });
      const error = yield* Effect.flip(send({ text: url, fail: true }));
      expect(error).toBeInstanceOf(Refused);
      expect(error).toMatchObject({ reason: hidden });
      // A composite gets the result without it too.
      const tell = yield* Tell;
      expect(yield* tell({ text: url })).toEqual({ sent: hidden });
    }).pipe(Effect.provide(withSecrets({ SEND_TOKEN: TOKEN }))),
  ));

test("a secret with characters that JSON escapes is hidden too", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const send = yield* Send;
      const error = yield* Effect.flip(send({ text: "TOKEN", fail: true }));
      expect(error).toMatchObject({ reason: "<redacted>" });
    }).pipe(Effect.provide(withSecrets({ SEND_TOKEN: 'a"b\\c\nd-é-xyz' }))),
  ));

class Pair extends Ability("pair", {
  description: "Give both secrets.",
  effect: "reads",
  input: {},
  output: { text: Schema.String },
  errors: [SecretMissing],
  secrets: { PAIR_USER: "a user", PAIR_KEY: "a key" },
}) {}

test("a secret that starts with another one is hidden whole", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const pair = yield* Pair;
      expect(yield* pair({})).toEqual({ text: "<redacted>" });
    }).pipe(
      Effect.provide(
        Pair.live(
          Effect.succeed(
            Effect.fnUntraced(function* (_, { secrets }) {
              return { text: Redacted.value(yield* secrets.PAIR_KEY) };
            }),
          ),
        ).layer.pipe(
          Layer.provide([
            RunLog.layerNoop,
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({
                PAIR_USER: "somebody",
                PAIR_KEY: "somebody:0123",
              }),
            ),
          ]),
        ),
      ),
    ),
  ));

test("a short secret stays, because it can be a part of any text", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const send = yield* Send;
      const { sent } = yield* send({ text: "a TOKEN", fail: false });
      expect(sent).toEqual({ "a abc": ["first", "a abc"] });
    }).pipe(Effect.provide(withSecrets({ SEND_TOKEN: "abc" }))),
  ));

const Email = Schema.String.check(Schema.isPattern(/^[a-z-]+@[a-z.]+$/u));
class Unknown extends Schema.TaggedError<Unknown>()("Unknown", {
  email: Email,
}) {}
const withoutSecret = Unknown.make({ email: "someone@example.com" });

/** The secret is a part of a field that has a rule. */
class Invite extends Ability("invite", {
  description: "Invite a user.",
  effect: "writes",
  input: { host: Schema.String, fail: Schema.Boolean },
  output: { email: Email },
  errors: [SecretMissing, Unknown],
  secrets: { INVITE_USER: "the name of a user" },
}) {}

const InviteLive = Invite.live(
  Effect.succeed(
    Effect.fnUntraced(function* ({ host, fail }, { secrets }) {
      const user = Redacted.value(yield* secrets.INVITE_USER);
      if (host === "other") {
        return yield* withoutSecret;
      }
      const email = `${user}@example.com`;
      return fail ? yield* Unknown.make({ email }) : { email };
    }),
  ),
);

test("a rule of a field does not make a hidden secret a crash", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { invoke } = yield* InviteLive.bound;
      const email = "<redacted>@example.com";
      expect(yield* invoke({ host: "own", fail: false })).toEqual({ email });
      expect(
        yield* Effect.flip(invoke({ host: "own", fail: true })),
      ).toMatchObject({ error: { _tag: "Unknown", email } });

      // An error without a secret stays the same one.
      const invite = yield* Invite;
      const error = yield* Effect.flip(invite({ host: "other", fail: true }));
      expect(error).toBe(withoutSecret);
    }).pipe(
      Effect.provide(
        InviteLive.layer.pipe(
          Layer.provide([
            RunLog.layerNoop,
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({ INVITE_USER: "somebody" }),
            ),
          ]),
        ),
      ),
    ),
  ));

test("only the secrets of the contract are there", () => {
  const wrong = Send.live(
    Effect.succeed((_, { secrets }) => {
      // @ts-expect-error -- the contract does not declare it
      const other: unknown = secrets.OTHER_TOKEN;
      return Effect.succeed({ sent: { [String(other)]: [] } });
    }),
  );
  expect(wrong.contract.name).toBe("send");
});

test("an ability hides the secrets of those that it uses in its own results", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const tell = yield* Tell;
      const kept = yield* keptResults;
      yield* tell({ text: `my ${TOKEN}` });
      expect(yield* kept("tell")).toMatchObject([
        { input: { text: "my <redacted>" } },
      ]);
    }).pipe(Effect.provide(withSecrets({ SEND_TOKEN: TOKEN }))),
  ));
