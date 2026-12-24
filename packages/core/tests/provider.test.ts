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

class Client extends Context.Service<Client, { readonly number: number }>()(
  "suco/tests/Client",
) {}

const about = {
  description: "Say which client it has.",
  effect: "reads",
  input: {},
  output: { client: Schema.NullOr(Schema.Int) },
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
        Effect.map((atCall) => ({
          client: Option.orElse(atStart, () => atCall).pipe(
            Option.map(({ number }) => number),
            Option.getOrNull,
          ),
        })),
      );
  }),
);

const clientOf = (name: string) =>
  Catalogue.pipe(
    Effect.flatMap((catalogue) => catalogue.get(name)),
    Effect.flatMap(({ invoke }) => invoke({})),
  );

test("provider clients are shared within one provider, kept on rename, and isolated per config", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let made = 0;
      const shared = Provider("example", {
        abilities: [FirstLive, SecondLive],
        clients: Layer.effect(
          Client,
          Effect.sync(() => {
            made += 1;
            return { number: made };
          }),
        ),
      });
      yield* Effect.gen(function* () {
        expect(yield* clientOf("first")).toEqual({ client: 1 });
        expect(yield* clientOf("second")).toEqual({ client: 1 });
        expect(yield* clientOf("outside")).toEqual({ client: null });
      }).pipe(
        Effect.provide(
          Catalogue.layer([
            ...shared.abilities,
            ...Provider("other", { abilities: [OutsideLive] }).abilities,
          ]).pipe(Layer.provide(RunLog.layerNoop)),
        ),
      );

      const renamed: ReadonlyArray<unknown> = shared.abilities.map((a) =>
        a.withName(`someone/${a.contract.name}`),
      );
      expect(
        yield* clientOf("someone/second").pipe(
          Effect.provide(
            Catalogue.layer<never>([], renamed.filter(isImplementation)).pipe(
              Layer.provide(RunLog.layerNoop),
            ),
          ),
        ),
      ).toEqual({ client: 2 });

      const withNumber = (number: number) =>
        Layer.effect(
          Client,
          Config.Int("NUMBER").pipe(
            Effect.orDie,
            Effect.map((n) => ({ number: n })),
          ),
        ).pipe(
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({ NUMBER: number }),
            ),
          ),
        );
      const providers = [
        Provider("one", { abilities: [FirstLive], clients: withNumber(1) }),
        Provider("two", { abilities: [SecondLive], clients: withNumber(2) }),
      ];
      const inFolders: ReadonlyArray<unknown> = Provider("three", {
        abilities: [
          Third.live(Effect.provide(withClient, withNumber(3))),
          Fourth.live(
            Effect.succeed(() =>
              Effect.flatMap(withClient, (run) => run()).pipe(
                Effect.provide(withNumber(4)),
              ),
            ),
          ),
        ],
      }).abilities;
      yield* Effect.gen(function* () {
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
      );
    }),
  ));
