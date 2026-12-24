import { expect, test } from "bun:test";
import {
  Config,
  ConfigProvider,
  Context,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import { Ability, isImplementation, Provider } from "../src/ability/index.ts";
import { Catalogue } from "../src/catalogue/index.ts";
import { RunLog } from "../src/runs/index.ts";

/** A client that says how many of it there are. */
class Client extends Context.Service<Client, { readonly number: number }>()(
  "suco/tests/Client",
) {}

const output = { client: Schema.NullOr(Schema.Int) };
const about = {
  description: "Say which client it has.",
  effect: "reads",
  input: {},
  output,
} as const;

class First extends Ability("first", about) {}
class Second extends Ability("second", about) {}
class Third extends Ability("third", about) {}
class Fourth extends Ability("fourth", about) {}
class Outside extends Ability("outside", about) {}

const withClient = Effect.gen(function* () {
  const { number } = yield* Client;
  return () => Effect.succeed({ client: number });
});
const FirstLive = First.live(withClient);
const SecondLive = Second.live(withClient);
const OutsideLive = Outside.live(
  Effect.gen(function* () {
    const atStart = yield* Effect.serviceOption(Client);
    return () =>
      Effect.serviceOption(Client).pipe(
        Effect.map((atCall) =>
          Option.orElse(atStart, () => atCall).pipe(
            Option.map(({ number }) => number),
            Option.getOrNull,
          ),
        ),
        Effect.map((client) => ({ client })),
      );
  }),
);

const freshProvider = () => {
  let made = 0;
  const clients = Layer.effect(
    Client,
    Effect.sync(() => {
      made += 1;
      return { number: made };
    }),
  );
  return Provider("example", { abilities: [FirstLive, SecondLive], clients });
};

test("abilities of a provider share its clients, and others do not have them", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const catalogue = yield* Catalogue;
      const clientOf = (name: string) =>
        catalogue
          .get(name)
          .pipe(Effect.flatMap((ability) => ability.invoke({})));
      expect(yield* clientOf("first")).toEqual({ client: 1 });
      expect(yield* clientOf("second")).toEqual({ client: 1 });
      expect(yield* clientOf("outside")).toEqual({ client: null });
    }).pipe(
      Effect.provide(
        Catalogue.layer([
          ...freshProvider().abilities,
          ...Provider("other", { abilities: [OutsideLive] }).abilities,
        ]).pipe(Layer.provide(RunLog.layerNoop)),
      ),
    ),
  ));

test("an ability keeps the clients of its provider under another name", () => {
  const { abilities } = freshProvider();
  const renamed: ReadonlyArray<unknown> = abilities.map((ability) =>
    ability.withName(`someone/${ability.contract.name}`),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const catalogue = yield* Catalogue;
      const { invoke } = yield* catalogue.get("someone/second");
      expect(yield* invoke({})).toEqual({ client: 1 });
    }).pipe(
      Effect.provide(
        Catalogue.layer<never>([], renamed.filter(isImplementation)).pipe(
          Layer.provide(RunLog.layerNoop),
        ),
      ),
    ),
  );
});

/** A client with a setting, as one that knows the address of its server. */
const settingsClient = Layer.effect(
  Client,
  Config.Int("NUMBER").pipe(
    Effect.orDie,
    Effect.map((number) => ({ number })),
  ),
);
const withNumber = (number: number) =>
  settingsClient.pipe(
    Layer.provide(
      ConfigProvider.layer(ConfigProvider.fromUnknown({ NUMBER: number })),
    ),
  );
const clientOf = (name: string) =>
  Catalogue.pipe(
    Effect.flatMap((catalogue) => catalogue.get(name)),
    Effect.flatMap(({ invoke }) => invoke({})),
  );

test("providers and abilities in folders with the same client have their own settings", () => {
  const providers = [
    Provider("one", { abilities: [FirstLive], clients: withNumber(1) }),
    Provider("two", { abilities: [SecondLive], clients: withNumber(2) }),
  ];
  const inFolders: ReadonlyArray<unknown> = Provider("three", {
    abilities: [
      Third.live(Effect.provide(withClient, withNumber(3))),
      // It makes its client when it is called.
      Fourth.live(
        Effect.succeed(() =>
          Effect.flatMap(withClient, (run) => run()).pipe(
            Effect.provide(withNumber(4)),
          ),
        ),
      ),
    ],
  }).abilities;
  return Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* clientOf("first")).toEqual({ client: 1 });
      expect(yield* clientOf("second")).toEqual({ client: 2 });
      expect(yield* clientOf("third")).toEqual({ client: 3 });
      expect(yield* clientOf("fourth")).toEqual({ client: 4 });
    }).pipe(
      Effect.provide(
        Catalogue.layer(
          providers.flatMap(({ abilities }) => abilities),
          inFolders.filter(isImplementation),
        ).pipe(Layer.provide(RunLog.layerNoop)),
      ),
    ),
  );
});
