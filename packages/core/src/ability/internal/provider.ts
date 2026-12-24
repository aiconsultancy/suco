import { Layer } from "effect";
import type { AbilityImplementation, AbilityKey } from "../service.ts";

/** Abilities of one area, such as a service or a kind of work. */
export interface Provider<out Err, out R> {
  /** People import what it has from `suco/<name>`. */
  readonly name: string;
  readonly abilities: ReadonlyArray<
    AbilityImplementation<Err, R | AbilityKey<string>>
  >;
}

/**
 * Effect makes a layer once for all that name it. Another provider can have the
 * same client with other settings, so each provider makes its own.
 */
const ownLayer = <Clients, Err, R>(clients: Layer.Layer<Clients, Err, R>) =>
  clients.pipe(Layer.fresh, Layer.build, Layer.effectContext);

const withClients = <Err, R, Clients, E2, R2>(
  ability: AbilityImplementation<Err, R>,
  clients: Layer.Layer<Clients, E2, R2>,
): AbilityImplementation<Err | E2, Exclude<R, Clients> | R2> => ({
  ...ability,
  layer: Layer.provide(ability.layer, clients),
  withName: (name) => withClients(ability.withName(name), clients),
});

type ErrorOf<Ability> =
  Ability extends AbilityImplementation<infer Err, unknown> ? Err : never;
/** What an ability needs besides other abilities, which the catalogue gives it. */
type NeedsOf<Ability> =
  Ability extends AbilityImplementation<unknown, infer R>
    ? Exclude<R, AbilityKey<string>>
    : never;

/**
 * Put the abilities of one area together, with the `clients` that only they can
 * use. The catalogue makes the clients once for all of them.
 */
export function Provider<
  const Abilities extends ReadonlyArray<
    AbilityImplementation<unknown, unknown>
  >,
  Clients = never,
  Err = never,
  R = never,
>(
  name: string,
  options: {
    readonly abilities: Abilities;
    readonly clients?: Layer.Layer<Clients, Err, R>;
  },
): Provider<
  ErrorOf<Abilities[number]> | Err,
  Exclude<NeedsOf<Abilities[number]>, Clients> | R
>;
export function Provider(
  name: string,
  options: {
    readonly abilities: ReadonlyArray<AbilityImplementation<unknown, unknown>>;
    readonly clients?: Layer.Layer<unknown, unknown, unknown>;
  },
): Provider<unknown, unknown> {
  const { abilities, clients } = options;
  if (clients === undefined) {
    return { name, abilities };
  }
  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the signature above has the exact types
  const own = ownLayer(clients);
  return {
    name,
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the signature above has the exact types
    abilities: abilities.map((ability) => withClients(ability, own)),
  };
}
