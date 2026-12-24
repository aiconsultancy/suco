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
const AT = "2026-12-24T07:00:00.000Z";

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
  tried: Schema.DateTimeUtcFromString,
}) {}

const envLayer = (env: Readonly<Record<string, string>>) =>
  Layer.mergeAll(
    RunLog.layerNoop,
    ConfigProvider.layer(ConfigProvider.fromUnknown(env)),
  );

class Send extends Ability("send", {
  description: "Send a text.",
  effect: "writes",
  input: { text: Schema.String, fail: Schema.Boolean },
  output: { sent: Schema.Record(Schema.String, Schema.Array(Schema.String)) },
  errors: [SecretMissing, Refused],
  secrets: { SEND_TOKEN: "a token of the text service" },
}) {}
const SendLive = Send.live(
  Effect.succeed(
    Effect.fnUntraced(function* ({ text, fail }, { secrets }) {
      const all = text.replaceAll(
        "TOKEN",
        Redacted.value(yield* secrets.SEND_TOKEN),
      );
      if (!fail) {
        return { sent: { [all]: ["first", all] } };
      }
      const tried = yield* Schema.decodeEffect(Schema.DateTimeUtcFromString)(
        AT,
      ).pipe(Effect.orDie);
      return yield* Refused.make({ reason: all, tried });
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
    return ({ text }) =>
      send({ text, fail: false }).pipe(
        Effect.map(({ sent }) => ({ sent: Object.keys(sent).join() })),
      );
  }),
);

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
      const total = yield* modify(({ total: before }) => [
        before + 1,
        { total: before + 1 },
      ]);
      return { total, named: Option.isSome(name) };
    }),
  ),
);

const withSecrets = (env: Readonly<Record<string, string>>) =>
  TellLive.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(SendLive.layer, CountLive.layer)),
    Layer.provideMerge(memoryStatesLayer),
    Layer.provide([
      RunLog.layerNoop,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
    ]),
  );

test("contracts inherit secrets, missing/empty fail cleanly, and undeclared secrets do not typecheck", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(Send.contract.secrets).toEqual({
        SEND_TOKEN: "a token of the text service",
      });
      expect(Tell.contract.secrets).toEqual({
        SEND_TOKEN: "a token of the text service",
        TELL_LIST: "the address of the list",
      });
      const wrong = Send.live(
        Effect.succeed((_, { secrets }) => {
          // @ts-expect-error -- the contract does not declare it
          const other: unknown = secrets.OTHER_TOKEN;
          return Effect.succeed({ sent: { [String(other)]: [] } });
        }),
      );
      expect(wrong.contract.name).toBe("send");

      yield* Effect.gen(function* () {
        expect(yield* Effect.flip((yield* Tell)({ text: "hi" }))).toEqual(
          SecretMissing.make({
            secret: "SEND_TOKEN",
            reason: "SEND_TOKEN is not set. It is a token of the text service",
          }),
        );
        expect(yield* (yield* Count)({})).toEqual({ total: 1, named: false });
      }).pipe(Effect.provide(withSecrets({})));

      const empty = yield* Send.pipe(
        Effect.flatMap((s) => s({ text: "hi", fail: false })),
        Effect.flip,
        Effect.provide(withSecrets({ SEND_TOKEN: "" })),
      );
      expect(empty._tag).toBe("SecretMissing");
    }),
  ));

test.each<readonly [string, string, string, boolean, string]>([
  [
    "result & composite",
    TOKEN,
    "https://h/botTOKEN/TOKEN",
    false,
    "https://h/bot<redacted>/<redacted>",
  ],
  [
    "error payload",
    TOKEN,
    "https://h/botTOKEN/TOKEN",
    true,
    "https://h/bot<redacted>/<redacted>",
  ],
  ["JSON-escaped", 'a"b\\c\nd-é-xyz', "TOKEN", true, "<redacted>"],
  ["short (<8) kept", "abc", "a TOKEN", false, "a abc"],
])("secret redaction: %s", (_, secret, text, fail, expected) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const send = yield* Send;
      if (fail) {
        const err = yield* Effect.flip(send({ text, fail: true }));
        expect(err).toBeInstanceOf(Refused);
        expect(err).toMatchObject({ reason: expected });
      } else {
        expect(yield* send({ text, fail: false })).toEqual({
          sent: { [expected]: ["first", expected] },
        });
        expect(yield* (yield* Tell)({ text })).toEqual({ sent: expected });
      }
    }).pipe(Effect.provide(withSecrets({ SEND_TOKEN: secret }))),
  ),
);

test("overlapping secrets, kept results, and pattern-checked fields redact safely", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        yield* (yield* Tell)({ text: `my ${TOKEN}` });
        expect(yield* (yield* keptResults)("tell")).toMatchObject([
          { input: { text: "my <redacted>" } },
        ]);
      }).pipe(Effect.provide(withSecrets({ SEND_TOKEN: TOKEN })));

      const Email = Schema.String.check(Schema.isPattern(/^[a-z-]+@[a-z.]+$/u));
      class Unknown extends Schema.TaggedError<Unknown>()("Unknown", {
        email: Email,
      }) {}
      const clean = Unknown.make({ email: "someone@example.com" });
      class Invite extends Ability("invite", {
        description: "Invite with overlapping secrets.",
        effect: "writes",
        input: { mode: Schema.Literals(["ok", "fail", "clean", "pair"]) },
        output: { email: Email },
        errors: [SecretMissing, Unknown],
        secrets: { USER: "user", KEY: "key" },
      }) {}
      const InviteLive = Invite.live(
        Effect.succeed(
          Effect.fnUntraced(function* ({ mode }, { secrets }) {
            if (mode === "clean") {
              return yield* clean;
            }
            const value = Redacted.value(
              yield* mode === "pair" ? secrets.KEY : secrets.USER,
            );
            const email = `${value}@example.com`;
            return mode === "fail" ? yield* Unknown.make({ email }) : { email };
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const { invoke } = yield* InviteLive.bound;
        const email = "<redacted>@example.com";
        expect(yield* invoke({ mode: "ok" })).toEqual({ email });
        expect(yield* invoke({ mode: "pair" })).toEqual({ email });
        expect(yield* Effect.flip(invoke({ mode: "fail" }))).toMatchObject({
          error: { _tag: "Unknown", email },
        });
        expect(yield* Effect.flip((yield* Invite)({ mode: "clean" }))).toBe(
          clean,
        );
      }).pipe(
        Effect.provide(
          InviteLive.layer.pipe(
            Layer.provide(envLayer({ USER: "somebody", KEY: "somebody-more" })),
          ),
        ),
      );
    }),
  ));
