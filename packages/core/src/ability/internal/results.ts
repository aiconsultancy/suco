import { DateTime, Effect, Option, Schema } from "effect";
import { AbilityStates, StateUnavailable } from "../../state/service.ts";

/** The result of a call that did not fail, and what the caller gave. */
export const KeptResult = Schema.Struct({
  /** When the call ended. */
  at: Schema.String.annotate({ format: "date-time" }),
  input: Schema.Json,
  output: Schema.Json,
});
export type KeptResult = typeof KeptResult.Type;

const decodeResults = Schema.decodeUnknownEffect(Schema.Array(KeptResult));

/** D1 of Cloudflare keeps at most 2 MB in one value. This limit leaves some reserve. */
const MAX_BYTES = 1_500_000;

const encoder = new TextEncoder();
const encodeResult = Schema.encodeEffect(Schema.fromJsonString(KeptResult));
const bytesOf = (result: KeptResult) =>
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
  return {
    stored: slot.read.pipe(Effect.flatMap(decode), unavailable),
    clear: slot
      .modify(() => Effect.succeed([undefined, Option.none()]))
      .pipe(unavailable),
    /** Keep one more, and forget the oldest if there are more than `count`. */
    keep: Effect.fnUntraced(function* (
      result: Omit<KeptResult, "at">,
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

/** Read the results that an ability keeps for this project, by its name. */
export const keptResults = AbilityStates.pipe(
  Effect.map(
    (states) => (ability: string) => resultsOf(states, ability).stored,
  ),
);
