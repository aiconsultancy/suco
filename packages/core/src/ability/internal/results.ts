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

/** D1 of Cloudflare keeps at most 2 MB in a value, and this has some reserve. */
const MAX_BYTES = 1_500_000;

const encoder = new TextEncoder();
const encodeResult = Schema.encodeEffect(Schema.fromJsonString(KeptResult));
const bytesOf = (result: KeptResult) =>
  encodeResult(result).pipe(
    Effect.orDie,
    // With the comma after it.
    Effect.map((json) => encoder.encode(json).length + 1),
  );

/** The last `count` of `results`, or as many as there is space for. */
const newest = Effect.fnUntraced(function* (
  results: ReadonlyArray<KeptResult>,
  count: number,
) {
  const last = results.slice(-count);
  const sizes = yield* Effect.forEach(last, bytesOf);
  let bytes = 0;
  const tooOld = sizes.findLastIndex((size) => {
    bytes += size;
    return bytes > MAX_BYTES;
  });
  return last.slice(tooOld + 1);
});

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
    keep: (result: Omit<KeptResult, "at">, count: number) =>
      Effect.gen(function* () {
        const at = DateTime.formatIso(yield* DateTime.now);
        const latest = { at, ...result };
        if ((yield* bytesOf(latest)) > MAX_BYTES) {
          return yield* StateUnavailable.make({
            ability,
            reason: `It has more than ${String(MAX_BYTES)} bytes`,
          });
        }
        yield* slot.modify((stored) =>
          decode(stored).pipe(
            Effect.flatMap((before) => newest([...before, latest], count)),
            Effect.map((next) => [undefined, Option.some(next)] as const),
          ),
        );
      }).pipe(unavailable),
  };
};

/** Read the results that an ability keeps for this project, by its name. */
export const keptResults = AbilityStates.pipe(
  Effect.map(
    (states) => (ability: string) => resultsOf(states, ability).stored,
  ),
);
