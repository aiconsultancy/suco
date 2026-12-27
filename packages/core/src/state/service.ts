import { Context, Effect, Equal, HashMap, Layer, Ref } from "effect";
import { StateUnavailable } from "./errors.ts";
import { optimisticSlot, type StateSlot } from "./internal/slot.ts";

export { optimisticSlot, type StateSlot, StateUnavailable };

/** Who shares the state of an ability: one project, or all projects of a user. */
export type StateScope = "project" | "user";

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
    const states = yield* Ref.make(HashMap.empty<string, string>());
    return {
      slot: (ability) =>
        optimisticSlot(
          ability,
          Effect.succeed({
            read: Ref.get(states).pipe(
              Effect.map((all) => ({ text: HashMap.get(all, ability) })),
            ),
            swap: ({ text }, after) =>
              Ref.modify(states, (all) =>
                Equal.equals(HashMap.get(all, ability), text)
                  ? [true, HashMap.modifyAt(all, ability, () => after)]
                  : [false, all],
              ),
          }),
        ),
    };
  }),
);
