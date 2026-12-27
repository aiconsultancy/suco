import { Context, Effect, Layer, Option } from "effect";
import type {
  AbilityImplementation,
  AbilityKey,
  BoundAbility,
} from "../ability/index.ts";
import { AbilityNotFound } from "./errors.ts";
import { assemble, isOffered } from "./internal/assemble.ts";

export interface CatalogueContract {
  readonly abilities: ReadonlyArray<BoundAbility>;
  /** This also finds one that the catalogue does not offer, by its whole name. */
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

const makeCatalogue = (all: ReadonlyArray<BoundAbility>): CatalogueContract => {
  const byName = new Map(
    all.map((ability) => [ability.contract.name, ability]),
  );
  const abilities = all.filter(isOffered);
  return {
    abilities,
    get: (name) =>
      Effect.fromOption(Option.fromUndefinedOr(byName.get(name)), () =>
        AbilityNotFound.make({
          ability: name,
          available: abilities.map(({ contract }) => contract.name),
        }),
      ),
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
   * `optional` that cannot start is left out with a warning. One with a name such as
   * `say-hello (of this project)` is only for the abilities that use it: the catalogue does not offer it.
   */
  static layer<R, Err = never>(
    implementations: ReadonlyArray<
      AbilityImplementation<Err, R | AbilityKey<string>>
    >,
    optional: ReadonlyArray<
      AbilityImplementation<never, R | AbilityKey<string>>
    > = [],
  ) {
    return Layer.effect(
      Catalogue,
      assemble(implementations, optional).pipe(Effect.map(makeCatalogue)),
    );
  }
}
