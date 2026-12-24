import { Context, Effect, Layer } from "effect";
import type {
  AbilityImplementation,
  AbilityKey,
  BoundAbility,
} from "../ability/index.ts";
import { AbilityNotFound } from "./errors.ts";
import { assemble } from "./internal/assemble.ts";

export interface CatalogueContract {
  readonly abilities: ReadonlyArray<BoundAbility>;
  readonly get: (name: string) => Effect.Effect<BoundAbility, AbilityNotFound>;
  /** Abilities whose name or description contains every word of `query`. */
  readonly search: (query: string) => ReadonlyArray<BoundAbility>;
}

const matches = (
  { contract }: BoundAbility,
  words: ReadonlyArray<string>,
): boolean => {
  const text = `${contract.name} ${contract.description}`.toLowerCase();
  return words.every((word) => text.includes(word));
};

const makeCatalogue = (
  abilities: ReadonlyArray<BoundAbility>,
): CatalogueContract => {
  const byName = new Map(
    abilities.map((ability) => [ability.contract.name, ability]),
  );
  return {
    abilities,
    get: (name) => {
      const ability = byName.get(name);
      return ability === undefined
        ? Effect.fail(
            AbilityNotFound.make({
              ability: name,
              available: [...byName.keys()],
            }),
          )
        : Effect.succeed(ability);
    },
    search: (query) => {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      return abilities.filter((ability) => matches(ability, words));
    },
  };
};

/** The abilities that agents and people can find and run. */
export class Catalogue extends Context.Service<Catalogue, CatalogueContract>()(
  "suco/packages/core/src/catalogue/service/Catalogue",
) {
  /**
   * Start `implementations` in dependency order. Their own order is free. One of
   * `optional` that cannot start is left out with a warning.
   */
  static layer<R, Err = never>(
    implementations: ReadonlyArray<
      AbilityImplementation<Err, R | AbilityKey<string>>
    >,
    optional: ReadonlyArray<AbilityImplementation<never, never>> = [],
  ) {
    return Layer.effect(
      Catalogue,
      assemble(implementations, optional).pipe(Effect.map(makeCatalogue)),
    );
  }
}
