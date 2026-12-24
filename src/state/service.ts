import { Context, Effect, Layer, Option, SynchronizedRef } from "effect";
import { StateUnavailable } from "./errors.ts";

export { StateUnavailable };

/** Who shares the state of an ability: one project, or all projects of a user. */
export type StateScope = "project" | "user";

/** Gets the stored JSON, and returns a result with the JSON to store. */
type Change<A, E> = (
  stored: Option.Option<unknown>,
) => Effect.Effect<readonly [A, Option.Option<unknown>], E>;

/** What one ability remembers, as JSON. */
export interface StateSlot {
  readonly read: Effect.Effect<Option.Option<unknown>, StateUnavailable>;
  /**
   * Store what `change` returns, if nothing else changed the state meanwhile. A
   * store without locks runs `change` again if something did.
   */
  readonly modify: <A, E>(
    change: Change<A, E>,
  ) => Effect.Effect<A, E | StateUnavailable>;
}

interface AbilityStatesContract {
  readonly slot: (ability: string, scope: StateScope) => StateSlot;
}

/** Where abilities keep their state. Without a layer, each use of it fails. */
export const AbilityStates = Context.Reference<AbilityStatesContract>(
  "suco/state/AbilityStates",
  {
    defaultValue: () => ({
      slot: (ability) => {
        const missing = StateUnavailable.make({
          ability,
          reason: "No layer provides AbilityStates",
        });
        return { read: missing, modify: () => missing };
      },
    }),
  },
);

/** Keep state until the process exits. */
export const memoryStatesLayer = Layer.effect(
  AbilityStates,
  Effect.gen(function* () {
    const states = yield* SynchronizedRef.make<ReadonlyMap<string, unknown>>(
      new Map(),
    );
    return {
      slot: (ability) => ({
        read: SynchronizedRef.get(states).pipe(
          Effect.map((all) => Option.fromUndefinedOr(all.get(ability))),
        ),
        modify: (change) =>
          SynchronizedRef.modifyEffect(states, (all) =>
            change(Option.fromUndefinedOr(all.get(ability))).pipe(
              Effect.map(([result, next]) => {
                const others = [...all].filter(([key]) => key !== ability);
                return [
                  result,
                  new Map(
                    Option.isSome(next)
                      ? [...others, [ability, next.value]]
                      : others,
                  ),
                ] as const;
              }),
            ),
          ),
      }),
    };
  }),
);
