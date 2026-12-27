import { Effect, Layer, Option, Ref, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { AbilityStates, optimisticSlot } from "suco/state";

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
        const isSlot = sql.and([
          sql`${sql("scope")} = ${scope}`,
          sql`${sql("ability")} = ${ability}`,
        ]);
        const returning = sql`RETURNING ${sql("value")}`;

        return optimisticSlot(
          ability,
          Effect.as(prepare, {
            read: sql`SELECT ${sql("value")} FROM ${table} WHERE ${isSlot}`.pipe(
              Effect.flatMap(decodeRows),
              Effect.map(([row]) => ({
                text: Option.fromUndefinedOr(row?.value),
              })),
            ),
            swap: Effect.fnUntraced(function* ({ text }, after) {
              const from = Option.getOrNull(text);
              const to = Option.getOrNull(after);
              const isBefore = sql`${isSlot} AND ${sql("value")} = ${from}`;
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
            }),
          }),
        );
      },
    };
  }),
);
