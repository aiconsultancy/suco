import { expect, test } from "bun:test";
import {
  Cause,
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { Ability, keptResults, SecretMissing } from "../src/ability/index.ts";
import { RunLog } from "../src/runs/index.ts";
import { memoryStatesLayer } from "../src/state/index.ts";

const TOKEN = "not-a-real-one";
const Email = Schema.String.check(Schema.isPattern(/^[a-z-]+@[a-z.]+$/u));

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
  email: Schema.optionalKey(Email),
}) {}

class Send extends Ability("send", {
  description: "Echo text with secret.",
  effect: "writes",
  input: {
    text: Schema.String,
    mode: Schema.Literals(["ok", "fail", "optional"]),
  },
  output: {
    sent: Schema.Record(Schema.String, Schema.Array(Schema.String)),
    email: Schema.optionalKey(Email),
  },
  errors: [SecretMissing, Refused],
  secrets: { SEND_TOKEN: "a token of the text service" },
}) {}

const SendImplementation = Send.implement(
  Effect.succeed(
    Effect.fnUntraced(function* ({ text, mode }, { secrets }) {
      if (mode === "optional") {
        const has = Option.isSome(yield* Effect.option(secrets.SEND_TOKEN));
        return { sent: { has: [String(has)] } };
      }
      const all = text.replaceAll(
        "TOKEN",
        Redacted.value(yield* secrets.SEND_TOKEN),
      );
      return mode === "fail"
        ? yield* Refused.make({ reason: all })
        : { sent: { [all]: ["first", all] } };
    }),
  ),
);

class Tell extends Ability("tell", {
  description: "Wrap Send and keep results.",
  effect: "reads",
  input: { text: Schema.String },
  output: { sent: Schema.String },
  errors: [SecretMissing, Refused],
  uses: [Send],
  keepResults: 1,
  secrets: { TELL_LIST: "the address of the list" },
}) {}

const TellImplementation = Tell.implement(
  Effect.gen(function* () {
    const send = yield* Send;
    return ({ text }) =>
      send({ text, mode: "ok" }).pipe(
        Effect.map(({ sent }) => ({ sent: Object.keys(sent).join() })),
      );
  }),
);

const withEnv = (env: Readonly<Record<string, string>>) =>
  TellImplementation.layer.pipe(
    Layer.provideMerge(SendImplementation.layer),
    Layer.provideMerge(memoryStatesLayer),
    Layer.provide([
      RunLog.layerNoop,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
    ]),
  );

test("secrets inherit through uses, missing/empty fail cleanly, and undeclared secrets do not typecheck", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(Tell.contract.secrets).toEqual({
        SEND_TOKEN: "a token of the text service",
        TELL_LIST: "the address of the list",
      });
      const bad = Send.implement(
        Effect.succeed((_, { secrets }) => {
          // @ts-expect-error -- undeclared secret
          const other: unknown = secrets.OTHER_TOKEN;
          return Effect.succeed({ sent: { [String(other)]: [] } });
        }),
      );
      expect(bad.contract.name).toBe("send");

      yield* Effect.gen(function* () {
        expect(yield* Effect.flip((yield* Tell)({ text: "hi" }))).toEqual(
          SecretMissing.make({
            secret: "SEND_TOKEN",
            isSet: false,
            reason: "SEND_TOKEN is not set. It is a token of the text service",
          }),
        );
        expect(yield* (yield* Send)({ text: "", mode: "optional" })).toEqual({
          sent: { has: ["false"] },
        });
      }).pipe(Effect.provide(withEnv({})));

      expect(
        (yield* Send.pipe(
          Effect.flatMap((s) => s({ text: "hi", mode: "ok" })),
          Effect.flip,
          Effect.provide(withEnv({ SEND_TOKEN: "" })),
        ))._tag,
      ).toBe("SecretMissing");
    }),
  ));

test.each<readonly [string, string, string, "ok" | "fail", string]>([
  [
    "result & composite",
    TOKEN,
    "https://h/botTOKEN/TOKEN",
    "ok",
    "https://h/bot<redacted>/<redacted>",
  ],
  [
    "error payload",
    TOKEN,
    "https://h/botTOKEN/TOKEN",
    "fail",
    "https://h/bot<redacted>/<redacted>",
  ],
  ["JSON-escaped chars", 'a"b\\c\nd-é-xyz', "TOKEN", "fail", "<redacted>"],
  ["short (<8) kept", "abc", "a TOKEN", "ok", "a abc"],
])("secret redaction: %s", (_, secret, text, mode, expected) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const send = yield* Send;
      if (mode === "fail") {
        const err = yield* Effect.flip(send({ text, mode }));
        expect(err).toBeInstanceOf(Refused);
        expect(err).toMatchObject({ reason: expected });
      } else {
        expect(yield* send({ text, mode })).toEqual({
          sent: { [expected]: ["first", expected] },
        });
        expect(yield* (yield* Tell)({ text })).toEqual({ sent: expected });
      }
    }).pipe(Effect.provide(withEnv({ SEND_TOKEN: secret }))),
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
      }).pipe(Effect.provide(withEnv({ SEND_TOKEN: TOKEN })));

      const clean = Refused.make({
        reason: "ok",
        email: "someone@example.com",
      });
      class Invite extends Ability("invite", {
        description: "Invite with overlapping secrets.",
        effect: "writes",
        input: { mode: Schema.Literals(["ok", "fail", "clean", "pair"]) },
        output: { email: Email },
        errors: [SecretMissing, Refused],
        secrets: { USER: "user", KEY: "key" },
      }) {}
      const InviteImplementation = Invite.implement(
        Effect.succeed(
          Effect.fnUntraced(function* ({ mode }, { secrets }) {
            if (mode === "clean") {
              return yield* clean;
            }
            const val = Redacted.value(
              yield* mode === "pair" ? secrets.KEY : secrets.USER,
            );
            const email = `${val}@example.com`;
            return mode === "fail"
              ? yield* Refused.make({ reason: "no", email })
              : { email };
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const { invoke } = yield* InviteImplementation.bound;
        const email = "<redacted>@example.com";
        expect(yield* invoke({ mode: "ok" })).toEqual({ email });
        expect(yield* invoke({ mode: "pair" })).toEqual({ email });
        expect(yield* Effect.flip(invoke({ mode: "fail" }))).toMatchObject({
          error: { _tag: "Refused", email },
        });
        expect(yield* Effect.flip((yield* Invite)({ mode: "clean" }))).toBe(
          clean,
        );
      }).pipe(
        Effect.provide(
          InviteImplementation.layer.pipe(
            Layer.provide([
              RunLog.layerNoop,
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({
                  USER: "somebody",
                  KEY: "somebody-more",
                }),
              ),
            ]),
          ),
        ),
      );
    }),
  ));

test("a hidden secret can break a rule of an ability above, and nothing else can", () =>
  Effect.gen(function* () {
    const Email = Schema.String.check(
      Schema.isPattern(/^[a-z]+@shop\.example$/u),
    );
    const text = { text: Schema.String };
    class Unknown extends Schema.TaggedError<Unknown>()("Unknown", {
      email: Email,
    }) {}
    class Find extends Ability("find", {
      description: "Find a person.",
      effect: "reads",
      input: text,
      output: { email: Schema.String },
      errors: [SecretMissing, Unknown],
      secrets: { PERSON: "the name of a person" },
    }) {}
    class Ask extends Ability("ask", {
      description: "Find a person, by the address.",
      effect: "reads",
      input: text,
      output: { email: Email },
      errors: [SecretMissing, Unknown],
      uses: [Find],
    }) {}
    const FindImplementation = Find.implement(
      Effect.succeed(
        Effect.fnUntraced(function* ({ text: how }, { secrets }) {
          const email = `${Redacted.value(yield* secrets.PERSON)}@shop.example`;
          if (how === "fail") {
            return yield* Unknown.make({ email });
          }
          return { email: how === "wrong" ? "nobody" : email };
        }),
      ),
    );
    const AskImplementation = Ask.implement(
      Find.pipe(Effect.map((find) => find)),
    );
    const layer = AskImplementation.layer.pipe(
      Layer.provide(FindImplementation.layer),
      Layer.provide(memoryStatesLayer),
      Layer.provide(RunLog.layerNoop),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { PERSON: "somebody" } }),
        ),
      ),
    );
    const ask = yield* Ask.pipe(Effect.provide(layer));
    const email = "<redacted>@shop.example";
    expect(yield* ask({ text: "ok" })).toEqual({ email });
    expect(yield* Effect.flip(ask({ text: "fail" }))).toMatchObject({
      _tag: "Unknown",
      email,
    });
    const wrong = yield* Effect.exit(ask({ text: "wrong" }));
    expect(Exit.isFailure(wrong) && Cause.squash(wrong.cause)).toMatchObject({
      _tag: "AbilityContractViolation",
    });
  }).pipe(Effect.runPromise));
