import { Effect, Layer, Option, Ref, Schedule, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { AbilityStates, StateUnavailable } from "suco/state";

/** How often a call tries if other calls change the state at the same time. */
const TRIES = 20;

const Json = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeEffect(Json);
const encodeJson = Schema.encodeEffect(Json);
const Rows = Schema.Array(Schema.Struct({ value: Schema.String }));
const decodeRows = Schema.decodeUnknownEffect(Rows);

/**
 * Keep what abilities remember in the SQL database of a program. Programs that
 * share the database share the state.
 */
export const sqlState = Layer.effect(
  AbilityStates,
  Effect.gen(function* () {
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- Alchemy provides its databases as this, and the Effect version is pinned
    const sql = (yield* SqlClient).withoutTransforms();
    const table = sql("suco_state");
    const isPrepared = yield* Ref.make(false);

    // A Worker has no database while it loads, so this happens at the first use.
    const prepare = Effect.gen(function* () {
      if (yield* Ref.get(isPrepared)) {
        return;
      }
      yield* sql`CREATE TABLE IF NOT EXISTS ${table} (
        ${sql("scope")} TEXT NOT NULL,
        ${sql("ability")} TEXT NOT NULL,
        ${sql("value")} TEXT NOT NULL,
        PRIMARY KEY (${sql("scope")}, ${sql("ability")})
      )`;
      yield* Ref.set(isPrepared, true);
    });

    return {
      slot: (ability, scope) => {
        const unavailable = Effect.mapError(
          (cause: { readonly message: string }) =>
            StateUnavailable.make({ ability, reason: cause.message }),
        );
        const isSlot = sql.and([
          sql`${sql("scope")} = ${scope}`,
          sql`${sql("ability")} = ${ability}`,
        ]);

        const readText = prepare.pipe(
          Effect.andThen(
            sql`SELECT ${sql("value")} FROM ${table} WHERE ${isSlot}`,
          ),
          Effect.flatMap(decodeRows),
          Effect.map(([row]) => Option.fromUndefinedOr(row?.value)),
          unavailable,
        );
        const parse = (text: Option.Option<string>) =>
          text.pipe(
            Option.map(decodeJson),
            Effect.transposeOption,
            unavailable,
          );

        /** Put `after` in place of `before`. False if that is not there now. */
        const swap = Effect.fnUntraced(function* (
          before: Option.Option<string>,
          after: Option.Option<string>,
        ) {
          const from = Option.getOrNull(before);
          const to = Option.getOrNull(after);
          if (from === to) {
            return true;
          }
          const isBefore = sql`${isSlot} AND ${sql("value")} = ${from}`;
          const returning = sql`RETURNING ${sql("value")}`;
          if (to === null) {
            const removed =
              yield* sql`DELETE FROM ${table} WHERE ${isBefore} ${returning}`;
            return removed.length > 0;
          }
          const changed =
            from === null
              ? sql`INSERT INTO ${table} ${sql.insert({ scope, ability, value: to })}
                  ON CONFLICT DO NOTHING ${returning}`
              : sql`UPDATE ${table} SET ${sql("value")} = ${to}
                  WHERE ${isBefore} ${returning}`;
          return (yield* changed).length > 0;
        }, unavailable);

        return {
          read: readText.pipe(Effect.flatMap(parse)),
          modify: (change) =>
            Effect.gen(function* () {
              const before = yield* readText;
              const [result, next] = yield* change(yield* parse(before));
              const after = yield* next.pipe(
                Option.map(encodeJson),
                Effect.transposeOption,
                unavailable,
              );
              return (yield* swap(before, after))
                ? Option.some(result)
                : Option.none();
            }).pipe(
              Effect.repeat({
                until: Option.isSome,
                schedule: Schedule.spaced("20 millis").pipe(
                  Schedule.jittered,
                  Schedule.upTo({ times: TRIES - 1 }),
                ),
              }),
              Effect.flatMap((result) =>
                Effect.fromOption(result, () =>
                  StateUnavailable.make({
                    ability,
                    reason: "Too many other calls change it at this time",
                  }),
                ),
              ),
            ),
        };
      },
    };
  }),
);
