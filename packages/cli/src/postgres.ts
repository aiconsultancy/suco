import {
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  SynchronizedRef,
} from "effect";
import { AbilityStates, optimisticSlot } from "suco/state";
import { postgresUrl } from "./config.ts";

class PostgresFailed extends Schema.TaggedError<PostgresFailed>()(
  "PostgresFailed",
  {
    reason: Schema.String,
  },
) {
  override get message() {
    return this.reason;
  }
}
const failed = (reason: string) => PostgresFailed.make({ reason });
const unavailable = () =>
  failed(
    "Cannot read Postgres state. Check SUCO_STATE_POSTGRES_URL and database permissions.",
  );
const uncertain = () =>
  failed(
    "The Postgres write may have succeeded. A read cannot prove rollback. Do not repeat the change unless safe.",
  );
const rows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ value: Schema.String, version: Schema.String }),
  ).check(Schema.isMaxLength(1)),
);

// Interrupting the Effect alone would leave a blocked statement in the pool.
const interruptible =
  <A>(make: () => Bun.SQL.Query<A>) =>
  (signal: AbortSignal) => {
    const query = make();
    signal.addEventListener(
      "abort",
      () => {
        // cancel() returns the same query already observed by tryPromise.
        void query.cancel();
      },
      { once: true },
    );
    return query;
  };

const open = Effect.gen(function* () {
  const secret = yield* postgresUrl.pipe(
    Effect.mapError(() => failed("Postgres needs SUCO_STATE_POSTGRES_URL")),
  );
  const url = URL.parse(Redacted.value(secret));
  const invalid = () =>
    failed(
      "Invalid SUCO_STATE_POSTGRES_URL. Use a Postgres URL with user, password, host and database, without options except sslmode=verify-full.",
    );
  if (
    !url ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.username ||
    !url.password ||
    !url.hostname ||
    !/^\/[^/]+$/u.test(url.pathname) ||
    url.hash ||
    (url.search && url.search !== "?sslmode=verify-full")
  ) {
    return yield* invalid();
  }
  if (url.hostname !== "127.0.0.1" && url.hostname !== "[::1]") {
    url.search = "?sslmode=verify-full";
  }
  const sql = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        new Bun.SQL(url.href, {
          prepare: false,
          connectionTimeout: 10,
          max: 4,
        }),
      catch: invalid,
    }),
    (client) => Effect.promise(() => client.close({ timeout: 0 })),
  );
  const prepared = yield* SynchronizedRef.make(false);
  const create = Effect.tryPromise({
    try: interruptible(
      () => sql`CREATE TABLE IF NOT EXISTS public.suco_cli_state (
      scope TEXT NOT NULL, ability TEXT NOT NULL, value TEXT NOT NULL,
      version UUID NOT NULL DEFAULT gen_random_uuid(), PRIMARY KEY(scope,ability))`,
    ),
    // Concurrent first use can race in pg_type. A unique violation alone proves nothing.
    catch: (error) =>
      error instanceof Bun.SQL.PostgresError && error.errno === "23505"
        ? "raced"
        : unavailable(),
  }).pipe(
    Effect.catchIf(
      (error) => error === "raced",
      // Check columns and the conflict key without changing any rows.
      () =>
        Effect.tryPromise({
          try: interruptible(
            () => sql`EXPLAIN INSERT INTO public.suco_cli_state(scope,ability,value)
          VALUES ('','','') ON CONFLICT(scope,ability) DO UPDATE
          SET value=excluded.value,version=gen_random_uuid() RETURNING value,version`,
          ),
          catch: unavailable,
        }),
    ),
    Effect.timeout("10 seconds"),
    Effect.mapError(unavailable),
  );
  const prepare = SynchronizedRef.updateEffect(prepared, (ready) =>
    ready ? Effect.succeed(true) : Effect.as(create, true),
  );
  return { sql, prepare };
});

export const postgresStatesLayer = <E extends { readonly message: string }, R>(
  project: Effect.Effect<string, E, R>,
) =>
  Layer.effect(
    AbilityStates,
    Effect.gen(function* () {
      const context = yield* Effect.context<R>();
      const opened = yield* Effect.result(open);
      return {
        slot: (ability, scope) =>
          optimisticSlot<{
            text: Option.Option<string>;
            version: string | undefined;
          }>(
            ability,
            Effect.gen(function* () {
              const group =
                scope === "user"
                  ? "user"
                  : `projects/${yield* Effect.provideContext(project, context)}`;
              const { sql, prepare } = yield* Effect.fromResult(opened);
              yield* prepare;
              return {
                read: Effect.tryPromise({
                  try: interruptible(
                    () =>
                      sql`SELECT value,version FROM public.suco_cli_state WHERE scope=${group} AND ability=${ability}`,
                  ),
                  catch: unavailable,
                }).pipe(
                  Effect.timeout("10 seconds"),
                  Effect.flatMap(rows),
                  Effect.mapError(unavailable),
                  Effect.map(([row]) => ({
                    text: Option.fromUndefinedOr(row?.value),
                    version: row?.version,
                  })),
                ),
                swap: Effect.fnUntraced(function* ({ version }, after) {
                  const value = Option.getOrUndefined(after);
                  const { count, command } = yield* Effect.tryPromise({
                    try: interruptible(() => {
                      if (version === undefined) {
                        return sql`INSERT INTO public.suco_cli_state(scope,ability,value) VALUES(${group},${ability},${value}) ON CONFLICT(scope,ability) DO NOTHING`;
                      }
                      return value === undefined
                        ? sql`DELETE FROM public.suco_cli_state WHERE scope=${group} AND ability=${ability} AND version=${version}`
                        : sql`UPDATE public.suco_cli_state SET value=${value},version=gen_random_uuid() WHERE scope=${group} AND ability=${ability} AND version=${version}`;
                    }),
                    catch: uncertain,
                  }).pipe(
                    Effect.timeout("10 seconds"),
                    Effect.mapError(uncertain),
                  );
                  const existing = value === undefined ? "DELETE" : "UPDATE";
                  const expected = version === undefined ? "INSERT" : existing;
                  if (command !== expected || (count !== 0 && count !== 1)) {
                    return yield* uncertain();
                  }
                  return count === 1;
                }),
              };
            }),
          ),
      };
    }),
  );
