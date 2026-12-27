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

/** The answer of `Send` for a text, with this secret. */
const answerOf = (text: string, secret: string) =>
  Send.pipe(
    Effect.flatMap((send) => send({ text, mode: "ok" })),
    Effect.map(({ sent }) => Object.keys(sent).join()),
    Effect.provide(withEnv({ SEND_TOKEN: secret })),
    Effect.runPromise,
  );

const STRANGE = 'tök/e+n "of"\\1&%😀';
const base64 = (text: string) => Buffer.from(text).toString("base64");
test.each<readonly [string, string, string]>([
  ["address", encodeURIComponent(STRANGE), "<redacted>"],
  ["form", new URLSearchParams([["", STRANGE]]).toString(), "=<redacted>"],
  [
    "address in small letters",
    encodeURIComponent(STRANGE).replaceAll(/%../gu, (one) => one.toLowerCase()),
    "<redacted>",
  ],
  // An address can have some letters as they are.
  ["part of a path", encodeURI(STRANGE), "<redacted>"],
  [
    "part of a path in a JSON of PHP",
    encodeURI(STRANGE).replaceAll("/", String.raw`\/`),
    "<redacted>",
  ],
  ["JSON", JSON.stringify({ a: STRANGE }), '{"a":"<redacted>"}'],
  // As Python, Go and PHP write it.
  [
    "JSON with codes",
    JSON.stringify(STRANGE)
      .replaceAll(
        /[^ -~]/gu,
        (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, "0")}`,
      )
      .replace("&", String.raw`\u0026`)
      .replace("/", String.raw`\/`)
      .replaceAll(/\\u[\da-f]{4}/gu, (one) =>
        one === String.raw`\ud83d` ? String.raw`\ud83d\uDE00` : one,
      ),
    '"<redacted>"',
  ],
  ...["", "u", "us", "usr:", "me@example.com:"].flatMap((before) =>
    ["", ":", "::", " and more"].map(
      (after) =>
        [
          `Base64 with "${before}" and "${after}"`,
          `Basic ${base64(`${before}${STRANGE}${after}`)}.`,
          "Basic <redacted>.",
        ] as const,
    ),
  ),
])("a secret is hidden in this form too: %s", async (_, text, expected) => {
  expect(text).not.toContain(STRANGE);
  expect(await answerOf(text, STRANGE)).toBe(expected);
});

test("the letters + and / of Base64 can be others", async () => {
  const secret = "~~~???-of-nobody";
  const text = base64(secret);
  expect(text).toStartWith("fn5+Pz8/");
  for (const one of [
    text,
    encodeURIComponent(text),
    text.replaceAll("/", String.raw`\/`),
    Buffer.from(secret).toString("base64url"),
  ]) {
    expect(await answerOf(`?a=${one}`, secret)).toMatch(
      /^\?a=<redacted>(?:%3D)*$/u,
    );
  }
});

test("a short secret is in many words, so no form of it is hidden", async () => {
  for (const secret of ["a", "1234", "1234567"]) {
    const text = `${secret} ${base64(secret)} ${base64(`:${secret}`)} ${secret}%20`;
    expect(await answerOf(text, secret)).toBe(text);
  }
  // From 8 letters on, and only itself.
  const words = "internal interna1 aW50ZXJuYTE= aW50ZXJuYWw= a/b/internals";
  expect(await answerOf(words, "internal")).toBe(
    "<redacted> interna1 aW50ZXJuYTE= <redacted> a/b/<redacted>s",
  );
});

test("a very long text with a secret in it needs no long time", async () => {
  const long = "aB3/".repeat(1_000_000);
  const start = performance.now();
  expect(await answerOf(`${long} ${base64(TOKEN)}`, TOKEN)).toBe(
    `${long} <redacted>`,
  );
  expect(performance.now() - start).toBeLessThan(2000);
});

test("a very long secret is hidden too, and does not break the run", async () => {
  // Such as the file of a sign-in for Kubernetes. As a pattern, it is too large for JavaScript.
  const secret = '- "a": /b+c\\\n'.repeat(10_000);
  const text = `${secret} ${JSON.stringify(secret)} ${base64(`me:${secret}`)}`;
  expect(await answerOf(text, secret)).toBe(
    '<redacted> "<redacted>" <redacted>',
  );
});

test("a secret with many \\ in a row needs no long time", async () => {
  const start = performance.now();
  // In JSON, one `\` is two, so there were many ways to read these.
  const text = "\\".repeat(54);
  expect(await answerOf(text, `${"\\".repeat(26)}x`)).toBe(text);
  expect(performance.now() - start).toBeLessThan(1000);
});

test("an error hides the declared secret first, or a part of it could stay", async () => {
  const error = await Send.pipe(
    Effect.flatMap((send) => send({ text: "It is TOKEN.", mode: "fail" })),
    Effect.flip,
    // Its end alone looks like a key.
    Effect.provide(withEnv({ SEND_TOKEN: "of-nobody/ghp_not1a2real3one" })),
    Effect.runPromise,
  );
  expect(error).toMatchObject({ reason: "It is <redacted>." });
});

test("a secret with a colour in its middle is hidden, and other colours stay", async () => {
  const [red, end] = ["\u001B[31m", "\u001B[0m"];
  const parts = `not-a${red}-real${end}-one`;
  expect(await answerOf(`${red}It${end} is ${parts}.`, TOKEN)).toBe(
    "It is <redacted>.",
  );
  const link = `\u001B]8;;https://host/?key=${TOKEN}\u0007${red}here${end}`;
  expect(await answerOf(link, TOKEN)).toBe(link.replace(TOKEN, "<redacted>"));
  const error = await Send.pipe(
    Effect.flatMap((send) => send({ text: `It is ${parts}.`, mode: "fail" })),
    Effect.flip,
    Effect.provide(withEnv({ SEND_TOKEN: TOKEN })),
    Effect.runPromise,
  );
  expect(error).toMatchObject({ reason: "It is <redacted>." });
});

test("a secret in bytes is hidden, and the bytes can still be read", () => {
  const secret = "of-nobödy-1";
  const fields = {
    bytes: Schema.Uint8Array,
    same: Schema.Uint8Array,
    near: Schema.Uint8Array,
    text: Schema.String,
  };
  class Broken extends Schema.TaggedError<Broken>()("Broken", fields) {}
  class Give extends Ability("give", {
    description: "Give a file.",
    effect: "reads",
    input: { fails: Schema.Boolean },
    output: fields,
    errors: [Broken],
    secrets: { KEY: "a key" },
  }) {}
  const bytesOf = (text: string) => new Uint8Array(Buffer.from(text));
  const given = {
    bytes: bytesOf(`\u0000ü key=${secret}\n`),
    // Its Base64 looks like a key.
    same: bytesOf("This Has 12 Words, and is 34 Bytes or more"),
    // Its Base64 differs from that of the secret only in the last letter.
    near: bytesOf("of-nobödy-2"),
    text: `password=${secret}, password=hunter2`,
  };
  const GiveImplementation = Give.implement(
    Effect.succeed(({ fails }) =>
      fails ? Effect.fail(Broken.make(given)) : Effect.succeed(given),
    ),
  );
  return Effect.gen(function* () {
    const give = yield* Give;
    const hidden = { ...given, bytes: bytesOf("\u0000ü key=<redacted>\n") };
    expect(yield* give({ fails: false })).toEqual({
      ...hidden,
      text: "password=<redacted>, password=hunter2",
    });
    expect(yield* Effect.flip(give({ fails: true }))).toMatchObject({
      ...hidden,
      text: "password=<hidden>, password=<hidden>",
    });
  }).pipe(
    Effect.provide(GiveImplementation.layer),
    Effect.provide([
      memoryStatesLayer,
      RunLog.layerNoop,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { KEY: secret } })),
    ]),
    Effect.runPromise,
  );
});

test("an error hides what looks like a secret, and a result does not", () =>
  Effect.gen(function* () {
    const Rows = Schema.Struct({
      rows: Schema.Array(
        Schema.Struct({ name: Schema.String, at: Schema.Int }),
      ),
      kind: Schema.Literals(["token", "password"]),
      byName: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
    });
    class Broken extends Schema.TaggedError<Broken>()("Broken", {
      reason: Schema.String,
      ...Rows.fields,
    }) {}
    const Key = Schema.String.check(Schema.isPattern(/^[\w=]+$/u));
    class Closed extends Schema.TaggedError<Closed>()("Closed", { key: Key }) {}
    const text = "at //me:hunter2@host: password=hunter2, 7 of 9";
    const rows = {
      rows: [{ name: "Authorization: Bearer abcdef0123456", at: 7 }],
      kind: "token",
      byName: { "a b": "PGPASSWORD=hunter2", none: null },
    } as const;
    const input = {
      how: Schema.Literals(["ok", "broken", "closed", "plain"]),
    };
    class Ask extends Ability("ask", {
      description: "Ask a program.",
      effect: "reads",
      input,
      output: { text: Schema.String },
      errors: [Broken, Closed],
    }) {}
    const plain = Object.assign(Closed.make({ key: "abc" }), { cause: "why" });
    const AskImplementation = Ask.implement(
      Effect.succeed(({ how }) => {
        if (how === "ok") {
          return Effect.succeed({ text });
        }
        return Effect.fail(
          {
            broken: Broken.make({ reason: text, ...rows }),
            closed: Closed.make({ key: "token=hunter2" }),
            plain,
          }[how],
        );
      }),
    );
    // One above gives the error on, and its rules are the same.
    class Above extends Ability("above", {
      description: "Ask it again.",
      effect: "reads",
      input,
      output: { text: Schema.String, key: Schema.optionalKey(Key) },
      errors: [Broken, Closed],
      uses: [Ask],
    }) {}
    const AboveImplementation = Above.implement(
      Effect.map(
        Ask,
        (ask) =>
          ({ how }) =>
            ask({ how }).pipe(
              Effect.catchTag("Closed", (error) =>
                how === "plain"
                  ? Effect.fail(error)
                  : Effect.succeed({ text: "", key: error.key }),
              ),
            ),
      ),
    );
    yield* Effect.gen(function* () {
      const ask = yield* Ask;
      const above = yield* Above;
      expect(yield* ask({ how: "ok" })).toEqual({ text });
      const hidden = {
        _tag: "Broken",
        reason: "at //me:<hidden>@host: password=<hidden>, 7 of 9",
        rows: [{ name: "Authorization: <hidden>", at: 7 }],
        kind: "token",
        byName: { "a b": "PGPASSWORD=<hidden>", none: null },
      } as const;
      for (const one of [ask, above]) {
        const error = yield* Effect.flip(one({ how: "broken" }));
        expect(error).toBeInstanceOf(Broken);
        expect(error).toMatchObject(hidden);
      }
      expect(yield* Effect.flip(ask({ how: "closed" }))).toMatchObject({
        key: "token=<hidden>",
      });
      expect(yield* above({ how: "closed" })).toMatchObject({
        key: "token=<hidden>",
      });
      // With nothing to hide, it is the same error, with all that it has.
      expect(yield* Effect.flip(ask({ how: "plain" }))).toBe(plain);
    }).pipe(
      Effect.provide(
        AboveImplementation.layer.pipe(
          Layer.provideMerge(AskImplementation.layer),
          Layer.provide([memoryStatesLayer, RunLog.layerNoop]),
        ),
      ),
    );
  }).pipe(Effect.runPromise));
