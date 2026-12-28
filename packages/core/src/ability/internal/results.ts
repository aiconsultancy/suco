import { Context, DateTime, Effect, Equal, Option, Schema } from "effect";
import { AbilityStates, StateUnavailable } from "../../state/service.ts";

/** The result of a call that did not fail, and what the caller gave. */
export const KeptResult = Schema.Struct({
  /** When the call ended. */
  at: Schema.String.annotate({ format: "date-time" }),
  input: Schema.Json,
  output: Schema.Json,
});
export type KeptResult = typeof KeptResult.Type;

// A hidden field name can disappear when encoded. The stored JSON alone cannot tell us.
const Stored = Schema.Struct({
  ...KeptResult.fields,
  inputIntact: Schema.optionalKey(Schema.Boolean),
});
const decodeResults = Schema.decodeUnknownEffect(Schema.Array(Stored));
const publicResult = ({ at, input, output }: KeptResult) => ({
  at,
  input,
  output,
});

/** D1 of Cloudflare keeps at most 2 MB in one value. This limit leaves some reserve. */
const MAX_BYTES = 1_500_000;

const encoder = new TextEncoder();
const encodeResult = Schema.encodeEffect(Schema.fromJsonString(Stored));
const bytesOf = (result: typeof Stored.Type) =>
  encodeResult(result).pipe(
    Effect.orDie,
    // The comma after the result counts too.
    Effect.map((json) => encoder.encode(json).length + 1),
  );

/**
 * The results that `ability` keeps for this project, oldest first. They are beside
 * its state, so they are in the same place.
 */
export const resultsOf = (
  states: typeof AbilityStates.Service,
  ability: string,
) => {
  // The name of an ability has no dot, so this is not the state of another one.
  const slot = states.slot(`${ability}.results`, "project");
  const unavailable = Effect.mapError(
    ({ reason }: { readonly reason: string }) =>
      StateUnavailable.make({ ability, reason }),
  );
  const decode = (stored: Option.Option<unknown>) =>
    stored.pipe(
      Option.getOrElse(() => []),
      decodeResults,
      Effect.mapError(({ message }) =>
        StateUnavailable.make({
          ability,
          reason: `The kept results cannot be read. To start again, run \`suco state ${ability} --clear\`. ${message}`,
        }),
      ),
    );
  const read = slot.read.pipe(Effect.flatMap(decode), unavailable);
  return {
    stored: read.pipe(Effect.map((all) => all.map(publicResult))),
    last: (input: Schema.Json) =>
      read.pipe(
        Effect.map((all) => {
          const found = all.findLast(
            (one) => one.inputIntact === true && Equal.equals(one.input, input),
          );
          return found
            ? Option.some({ at: found.at, output: found.output })
            : Option.none();
        }),
      ),
    clear: slot
      .modify(() => Effect.succeed([undefined, Option.none()]))
      .pipe(unavailable),
    /** Keep one more, and forget the oldest if there are more than `count`. */
    keep: Effect.fnUntraced(function* (
      result: Omit<KeptResult, "at"> & { readonly inputIntact: boolean },
      count: number,
    ) {
      const at = DateTime.formatIso(yield* DateTime.now);
      const latest = { at, ...result };
      const size = yield* bytesOf(latest);
      if (size > MAX_BYTES) {
        return yield* StateUnavailable.make({
          ability,
          reason: `It has more than ${String(MAX_BYTES)} bytes`,
        });
      }
      yield* slot.modify(
        Effect.fnUntraced(function* (stored) {
          const before = yield* decode(stored);
          const last = [...before, latest].slice(-count);
          // Keep the newest suffix that still fits, counting the latest only once.
          let bytes = size;
          const sizes = yield* Effect.forEach(last.slice(0, -1), bytesOf);
          const tooOld = sizes.findLastIndex((n) => {
            bytes += n;
            return bytes > MAX_BYTES;
          });
          return [undefined, Option.some(last.slice(tooOld + 1))] as const;
        }),
      );
    }, unavailable),
  };
};

export const LastResult = Context.Reference<
  Effect.Effect<
    Option.Option<Pick<KeptResult, "at" | "output">>,
    StateUnavailable
  >
>("suco/ability/LastResult", {
  defaultValue: () => Effect.succeedNone,
});

/** The last result for this call's encoded input, without any caller's input. */
export const lastResult = Effect.flatten(LastResult);

/** Read the results that an ability keeps for this project, by its name. */
export const keptResults = AbilityStates.pipe(
  Effect.map(
    (states) => (ability: string) => resultsOf(states, ability).stored,
  ),
);
