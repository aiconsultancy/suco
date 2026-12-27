import { Effect, Option, Schema } from "effect";
import {
  type AbilityStates,
  type StateScope,
  StateUnavailable,
} from "../../state/service.ts";
import { jsonOf } from "./json.ts";

/** What an ability can do with its own state. */
export interface AbilityState<S> {
  readonly get: Effect.Effect<S, StateUnavailable>;
  /**
   * Change the state as one step, also for other processes. `change` returns a
   * result and the new state. If another call was faster, it runs again with the
   * state of now, so it must do nothing else.
   */
  readonly modify: <A>(
    change: (state: S) => readonly [A, S],
  ) => Effect.Effect<A, StateUnavailable>;
}

/** The state that a contract declares. */
export interface StateDeclaration<Codec extends Schema.Top = Schema.Top> {
  readonly schema: Codec;
  readonly initial: Codec["Type"];
  readonly scope: StateScope;
}

/** Connect the declared state of an ability to the place that keeps it. */
export const connectState = <S, Encoded>(
  states: typeof AbilityStates.Service,
  ability: string,
  declared: StateDeclaration<Schema.Codec<S, Encoded>> | undefined,
): AbilityState<S> => {
  if (declared === undefined) {
    // The types do not let the handler use a state that the contract does not declare.
    const missing = Effect.die(`${ability} has no state in its contract`);
    return { get: missing, modify: () => missing };
  }
  const { schema, initial, scope } = declared;
  const slot = states.slot(ability, scope);
  const json = jsonOf(schema);
  const decode = (stored: Option.Option<unknown>) =>
    Option.match(stored, {
      onNone: () => Effect.succeed(initial),
      onSome: (value) =>
        Schema.decodeUnknownEffect(json)(value).pipe(
          Effect.mapError((cause) =>
            StateUnavailable.make({
              ability,
              reason: `The stored state does not match its Schema. To start again, run \`suco state ${ability} --clear\`. ${cause.message}`,
            }),
          ),
        ),
    });
  return {
    get: slot.read.pipe(Effect.flatMap(decode)),
    modify: (change) =>
      slot.modify((stored) =>
        Effect.gen(function* () {
          const [result, next] = change(yield* decode(stored));
          const value = yield* Schema.encodeEffect(json)(next).pipe(
            Effect.orDie,
          );
          return [result, Option.some(value)] as const;
        }),
      ),
  };
};
