import { Effect, Equal, Option, Schedule, Schema } from "effect";
import { StateUnavailable } from "../errors.ts";

/** Gets the stored JSON, and returns a result with the JSON to store. */
type Change<A, E> = (
  stored: Option.Option<unknown>,
) => Effect.Effect<readonly [A, Option.Option<unknown>], E>;

/** What one ability remembers, as JSON. */
export interface StateSlot {
  readonly read: Effect.Effect<Option.Option<unknown>, StateUnavailable>;
  /**
   * Store what `change` returns, if nothing else changed the state in the meantime. If something
   * did, `change` runs again, so it must do nothing else.
   */
  readonly modify: <A, E>(
    change: Change<A, E>,
  ) => Effect.Effect<A, E | StateUnavailable>;
}

/** How often a call tries if others change the same state. Of 200 at the same time, the last needs nearly all. */
const TRIES = 100;

const Json = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeEffect(Json);
const encodeJson = Schema.encodeEffect(Json);

interface Failure {
  readonly message: string;
}
/** What a store has for one ability. A store can add what `swap` needs, such as the ETag of a bucket. */
interface Stored {
  readonly text: Option.Option<string>;
}
/** The state of one ability as JSON, which other programs can change at any time. */
interface StateText<Before extends Stored> {
  readonly read: Effect.Effect<Before, Failure>;
  /**
   * Put `after` in place of `before`, in one step. False if `before` is not there any more. `change`
   * then runs again, so this must have stored nothing. A client that sends a write again, because it got
   * no answer, can find its own first one there: this must fail, and not be false.
   */
  readonly swap: (
    before: Before,
    after: Option.Option<string>,
  ) => Effect.Effect<boolean, Failure>;
}

/**
 * A slot without a lock, so nobody waits while `change` runs. It stores what `change` returns only if
 * the state is still the same. If not, it reads again and runs `change` again. `connect` finds the
 * place of the state. It runs one time for each use of the slot, so all tries go to the same place.
 */
export const optimisticSlot = <Before extends Stored>(
  ability: string,
  connect: Effect.Effect<StateText<Before>, Failure>,
): StateSlot => {
  const unavailable = Effect.mapError(({ message }: Failure) =>
    StateUnavailable.make({ ability, reason: message }),
  );
  const parse = ({ text }: Stored) =>
    text.pipe(Option.map(decodeJson), Effect.transposeOption, unavailable);

  return {
    read: connect.pipe(
      Effect.flatMap(({ read }) => read),
      unavailable,
      Effect.flatMap(parse),
    ),
    modify: Effect.fnUntraced(function* (change) {
      const { read, swap } = yield* unavailable(connect);
      const result = yield* Effect.gen(function* () {
        const before = yield* unavailable(read);
        const [value, next] = yield* change(yield* parse(before));
        const after = yield* next.pipe(
          Option.map(encodeJson),
          Effect.transposeOption,
          unavailable,
        );
        return Equal.equals(before.text, after) ||
          (yield* unavailable(swap(before, after)))
          ? Option.some(value)
          : Option.none();
      }).pipe(
        Effect.repeat({
          until: Option.isSome,
          times: TRIES - 1,
          schedule: Schedule.spaced("20 millis").pipe(Schedule.jittered),
        }),
      );
      return yield* Effect.fromOption(result, () =>
        StateUnavailable.make({
          ability,
          reason: "Too many other calls change it at this time",
        }),
      );
    }),
  };
};
