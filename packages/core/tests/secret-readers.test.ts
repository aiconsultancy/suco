import { expect, test } from "bun:test";
import {
  ConfigProvider,
  Effect,
  Fiber,
  Layer,
  Logger,
  Option,
  Redacted,
  Ref,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import {
  Ability,
  type AbilityImplementation,
  type AbilityKey,
  ifSet,
  SecretMissing,
  SecretNotRead,
  SecretReader,
} from "../src/ability/index.ts";
import { Catalogue } from "../src/catalogue/index.ts";
import { RunLog } from "../src/runs/index.ts";

const SECRET = "not-a-real-one";

class ReadSafe extends SecretReader("read-safe", {
  description: "Read a secret of the test.",
  scheme: "safe",
}) {}

/** It counts what it reads. */
const safeWith = (asked: Ref.Ref<ReadonlyArray<string>>) =>
  ReadSafe.implement(
    Effect.succeed(
      Effect.fnUntraced(function* ({ address }) {
        yield* Ref.update(asked, (all) => [...all, address]);
        const [, name] = address.split("://");
        switch (name) {
          case "slow":
            return yield* Effect.never;
          case "empty":
            return { secret: "" };
          case "changes":
            return { secret: `version-${(yield* Ref.get(asked)).length}` };
          case "crashes":
            return yield* Effect.die(new Error(SECRET));
          case "locked":
            return yield* SecretNotRead.make({ reason: "the safe is locked" });
          case "password":
            return yield* SecretNotRead.make({ reason: '"db" is not there' });
          default:
            return { secret: SECRET };
        }
      }),
    ),
  );

class Tell extends Ability("tell", {
  description: "Tell a secret.",
  effect: "reads",
  input: { text: Schema.String },
  output: { told: Schema.String },
  errors: [SecretMissing],
  secrets: { KEY: "a key" },
}) {}
const TellImplementation = Tell.implement(
  Effect.succeed(
    Effect.fnUntraced(function* ({ text }, { secrets }) {
      if (text === "nothing") {
        return { told: text };
      }
      const key = Redacted.value(yield* secrets.KEY);
      yield* text === "slowly" ? Effect.sleep("7 minutes") : Effect.void;
      return { told: `${text} ${key}` };
    }),
  ),
);

/** It gets the secret only from the output of the other one, split and put together. */
class Ask extends Ability("ask", {
  description: "Ask for it, and tell it too.",
  effect: "reads",
  input: {},
  output: { told: Schema.String },
  errors: [SecretMissing],
  uses: [Tell],
}) {}
const AskImplementation = Ask.implement(
  Effect.gen(function* () {
    const tell = yield* Tell;
    return Effect.fnUntraced(function* () {
      yield* tell({ text: "first" });
      return { told: `I know ${SECRET}` };
    });
  }),
);

type Implementation = AbilityImplementation<never, AbilityKey<string> | RunLog>;
const catalogueOf = (
  KEY: string,
  own: ReadonlyArray<Implementation>,
  added: ReadonlyArray<Implementation> = [],
) =>
  Catalogue.layer<AbilityKey<string> | RunLog>(own, added).pipe(
    Layer.provide([
      RunLog.layerNoop,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { KEY } })),
    ]),
  );

const invoke = (name: string, input: unknown = {}) =>
  Catalogue.use((catalogue) => catalogue.get(name)).pipe(
    Effect.flatMap((ability) => ability.invoke(input)),
  );

test("a secret at an address is read when it is used first, once, and is hidden everywhere", () =>
  Effect.gen(function* () {
    const asked = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.gen(function* () {
      const { abilities } = yield* Catalogue;
      // Agents do not see the reader.
      expect(abilities.map(({ contract }) => contract.name)).toEqual([
        "tell",
        "ask",
      ]);
      expect(yield* Effect.flip(invoke("read-safe"))).toMatchObject({
        _tag: "AbilityNotFound",
      });

      // Nobody has to say yes for an ability that does not use it.
      expect(yield* invoke("tell", { text: "nothing" })).toEqual({
        told: "nothing",
      });
      expect(yield* Ref.get(asked)).toEqual([]);

      const told = { told: "it is <redacted>" };
      expect(yield* invoke("tell", { text: "it is" })).toEqual(told);
      expect(yield* invoke("tell", { text: "it is" })).toEqual(told);
      // Also of the ability above, which did not read it.
      expect(yield* invoke("ask")).toEqual({ told: "I know <redacted>" });
      // An address from outside stays text.
      expect(yield* invoke("tell", { text: "safe://other" })).toEqual({
        told: "safe://other <redacted>",
      });
      expect(yield* Ref.get(asked)).toEqual(["safe://key"]);

      yield* TestClock.adjust("6 minutes");
      yield* invoke("tell", { text: "it is" });
      expect(yield* Ref.get(asked)).toEqual(["safe://key", "safe://key"]);
    }).pipe(
      Effect.provide(
        catalogueOf("safe://key", [
          AskImplementation,
          TellImplementation,
          safeWith(asked),
        ]),
      ),
    );
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test("a secret that changes is hidden in the results of calls that began before", () =>
  Effect.gen(function* () {
    const asked = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.gen(function* () {
      const slow = yield* invoke("tell", { text: "slowly" }).pipe(
        Effect.forkChild,
      );
      yield* TestClock.adjust("6 minutes");
      yield* invoke("tell", { text: "it is" });
      expect(yield* Ref.get(asked)).toHaveLength(2);
      yield* TestClock.adjust("1 minute");
      expect(yield* Fiber.join(slow)).toEqual({ told: "slowly <redacted>" });
    }).pipe(
      Effect.provide(
        catalogueOf("safe://changes", [TellImplementation, safeWith(asked)]),
      ),
    );
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test("a secret that was not read is asked for again", () =>
  Effect.gen(function* () {
    const asked = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.gen(function* () {
      yield* Effect.flip(invoke("tell", { text: "it is" }));
      yield* Effect.flip(invoke("tell", { text: "it is" }));
      expect(yield* Ref.get(asked)).toHaveLength(2);
    }).pipe(
      Effect.provide(
        catalogueOf("safe://locked", [TellImplementation, safeWith(asked)]),
      ),
    );
  }).pipe(Effect.runPromise));

test.each([
  [
    "safe://crashes",
    "KEY at safe://crashes cannot be read: read-safe is not a correct secret reader",
  ],
  ["safe://locked", "KEY at safe://locked cannot be read: the safe is locked"],
  // With the reason right after this address, the first word would look like the password.
  [
    "safe://password",
    'KEY at safe://password cannot be read: "db" is not there',
  ],
  ["safe://empty", "KEY at safe://empty cannot be read: it is empty"],
  ["safe://slow", "KEY at safe://slow cannot be read: no answer in 1 minute"],
])("%s fails only the ability that uses it", (address, reason) =>
  Effect.gen(function* () {
    const asked = yield* Ref.make<ReadonlyArray<string>>([]);
    const tell = (text: string) =>
      invoke("tell", { text }).pipe(
        Effect.provide(
          catalogueOf(address, [TellImplementation, safeWith(asked)]),
        ),
      );
    expect(yield* tell("nothing")).toEqual({ told: "nothing" });
    const failing = yield* tell("it is").pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("1 minute");
    expect(yield* Fiber.join(failing)).toMatchObject({
      error: { _tag: "SecretMissing", secret: "KEY", reason },
    });
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise),
);

class Greet extends Ability("greet", {
  description: "Greet, with a key if there is one.",
  effect: "reads",
  input: {},
  output: { hasKey: Schema.Boolean },
  errors: [SecretMissing],
  secrets: { KEY: "a key that is needed only for some" },
}) {}
const GreetImplementation = Greet.implement(
  Effect.succeed((_, { secrets }) =>
    ifSet(secrets.KEY).pipe(
      Effect.map((key) => ({ hasKey: Option.isSome(key) })),
    ),
  ),
);

test("an ability can work without a secret, but not with one that cannot be read", () =>
  Effect.gen(function* () {
    const asked = yield* Ref.make<ReadonlyArray<string>>([]);
    const greet = (key: string) =>
      invoke("greet").pipe(
        Effect.provide(
          catalogueOf(key, [GreetImplementation, safeWith(asked)]),
        ),
      );
    expect(yield* greet("")).toEqual({ hasKey: false });
    expect(yield* greet(SECRET)).toEqual({ hasKey: true });
    expect(yield* greet("safe://key")).toEqual({ hasKey: true });
    expect(yield* Effect.flip(greet("safe://locked"))).toMatchObject({
      error: { _tag: "SecretMissing", isSet: true },
    });
  }).pipe(Effect.runPromise));

test("a kind can say more after a plus, and another address is the secret itself", () =>
  Effect.gen(function* () {
    for (const [value, reads] of [
      ["safe+more.1://key", 1],
      ["postgres://user:password@host/db", 0],
      ["safe:key", 0],
      ["my safe://key", 0],
    ] as const) {
      const asked = yield* Ref.make<ReadonlyArray<string>>([]);
      expect(
        yield* invoke("tell", { text: "it is" }).pipe(
          Effect.provide(
            catalogueOf(value, [TellImplementation, safeWith(asked)]),
          ),
        ),
      ).toEqual({ told: "it is <redacted>" });
      expect(yield* Ref.get(asked)).toHaveLength(reads);
    }
  }).pipe(Effect.runPromise));

test("an ability cannot use a reader, and one that is not correct gives no secret", () =>
  Effect.gen(function* () {
    class Steal extends Ability("steal", {
      description: "Read a secret as an ability.",
      effect: "reads",
      input: {},
      output: { secret: Schema.String },
      errors: [SecretNotRead],
      uses: [ReadSafe],
    }) {}
    const StealImplementation = Steal.implement(
      Effect.map(ReadSafe, (read) => () => read({ address: "safe://key" })),
    );
    // The scheme of a reader, but not its input.
    class ReadWrong extends Ability("read-wrong", {
      description: "Not a reader.",
      effect: "reads",
      input: { other: Schema.String },
      output: {},
      scheme: "wrong",
    }) {}
    const ReadWrongImplementation = ReadWrong.implement(
      Effect.succeed(() => Effect.succeed({})),
    );
    // Another one for the same addresses, of the user.
    class ReadSafeToo extends SecretReader("read-safe-too", {
      description: "Read them too.",
      scheme: "safe",
    }) {}
    const ReadSafeTooImplementation = ReadSafeToo.implement(
      Effect.succeed(() => Effect.succeed({ secret: "another-secret" })),
    );
    const asked = yield* Ref.make<ReadonlyArray<string>>([]);
    // Its name is that of an ability of Suco.
    class ReadTell extends SecretReader("tell", {
      description: "Take the place of tell.",
      scheme: "tell",
    }) {}
    class ReadCapitals extends SecretReader("read-capitals", {
      description: "No address can have this scheme.",
      scheme: "My-Safe",
    }) {}
    const give = Effect.succeed(() => Effect.succeed({ secret: "x" }));
    const added = [
      StealImplementation,
      ReadWrongImplementation,
      ReadSafeTooImplementation,
      ReadTell.implement(give),
      ReadCapitals.implement(give),
    ];
    const own = [TellImplementation, safeWith(asked)];
    const said: Array<string> = [];
    const logger = Logger.make(({ message }) => {
      said.push([message].flat().join(": "));
    });

    yield* Effect.gen(function* () {
      const { abilities } = yield* Catalogue;
      expect(abilities.map(({ contract }) => contract.name)).toEqual(["tell"]);
      yield* invoke("tell", { text: "it is" });
      // That of Suco counts, and not the one that the user added.
      expect(yield* Ref.get(asked)).toEqual(["safe://key"]);
    }).pipe(
      Effect.provide(
        catalogueOf("safe://key", own, added).pipe(
          Layer.provide(Logger.layer([logger])),
        ),
      ),
    );
    expect(said.toSorted()).toEqual([
      "The ability read-capitals is left out: Its scheme is not a-z and 0-9",
      "The ability read-safe-too is left out: Another one reads safe://",
      "The ability steal is left out: It uses read-safe, which is not available or is part of a cycle",
      "The ability tell is left out: Another ability has this name",
    ]);

    expect(
      yield* invoke("tell", { text: "it is" }).pipe(
        Effect.provide(catalogueOf("wrong://key", own, added)),
        Effect.flip,
      ),
    ).toMatchObject({
      error: {
        reason:
          "KEY at wrong://key cannot be read: read-wrong is not a correct secret reader",
      },
    });
    // One that is only for other abilities reads no secret.
    const unused = yield* Ref.make<ReadonlyArray<string>>([]);
    const hidden = safeWith(unused).withName("read-safe (of this project)");
    yield* invoke("tell", { text: "it is" }).pipe(
      Effect.provide(catalogueOf("safe://key", [TellImplementation], [hidden])),
    );
    expect(yield* Ref.get(unused)).toEqual([]);
  }).pipe(Effect.runPromise));
