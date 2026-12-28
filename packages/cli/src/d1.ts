// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import {
  Config,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  SynchronizedRef,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { AbilityStates, optimisticSlot } from "suco/state";

const addressPattern =
  /^d1:\/\/([0-9a-f]{32})\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/u;
export const D1Address = Schema.String.check(Schema.isPattern(addressPattern));

class D1Failed extends Schema.TaggedError<D1Failed>()("D1Failed", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}
const failed = (reason: string) => D1Failed.make({ reason });

const decodeReply = HttpClientResponse.schemaBodyJson(
  Schema.Struct({
    success: Schema.Literal(true),
    errors: Schema.Tuple([]),
    result: Schema.Tuple([
      Schema.Struct({
        success: Schema.Literal(true),
        results: Schema.Array(
          Schema.Struct({ value: Schema.String, version: Schema.String }),
        ).check(Schema.isMaxLength(1)),
        meta: Schema.optionalKey(Schema.Unknown),
      }),
    ]),
  }),
);

const decodeMutation = Schema.decodeUnknownEffect(
  Schema.Struct({ changes: Schema.Literals([0, 1]) }),
);

const open = Effect.fnUntraced(function* (address: string) {
  const http = yield* HttpClient.HttpClient;
  const match = addressPattern.exec(address);
  if (!match) {
    return yield* failed("Invalid D1 address");
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${match[1]}/d1/database/${match[2]}/query`;
  const missing = () => failed(`${address} needs CLOUDFLARE_API_TOKEN`);
  const token = yield* Config.Redacted("CLOUDFLARE_API_TOKEN").pipe(
    Effect.mapError(missing),
  );
  if (!/^\S+$/u.test(Redacted.value(token))) {
    return yield* missing();
  }

  const query = Effect.fnUntraced(
    function* (sql: string, params: ReadonlyArray<string> = []) {
      const request = yield* HttpClientRequest.post(url).pipe(
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.bodyJson({ sql, params }),
      );
      const response = yield* http.execute(request);
      if (response.status !== 200) {
        return yield* failed(`D1 returned HTTP ${String(response.status)}`);
      }
      const {
        result: [one],
      } = yield* decodeReply(response);
      return one;
    },
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    // Do not redirect or replay a write on a stale connection.
    Effect.provideService(FetchHttpClient.RequestInit, {
      redirect: "manual",
      keepalive: false,
    }),
    Effect.timeout("10 seconds"),
    Effect.mapError((error) =>
      Schema.is(D1Failed)(error) ? error : failed("No valid D1 reply"),
    ),
  );

  const write = (sql: string, params: ReadonlyArray<string>) =>
    query(sql, params).pipe(
      Effect.flatMap(({ meta }) =>
        decodeMutation(meta).pipe(
          Effect.mapError(() => failed("Invalid D1 change count")),
        ),
      ),
      Effect.map(({ changes }) => changes === 1),
      Effect.mapError(({ reason }) =>
        failed(
          `${reason}. The write may have succeeded. Check state before trying again.`,
        ),
      ),
    );
  const prepared = yield* SynchronizedRef.make(false);
  const create = query(`CREATE TABLE IF NOT EXISTS suco_cli_state (
    scope TEXT NOT NULL, ability TEXT NOT NULL, value TEXT NOT NULL,
    version TEXT NOT NULL DEFAULT (hex(randomblob(16))), PRIMARY KEY(scope,ability))`);
  const prepare = SynchronizedRef.updateEffect(prepared, (ready) =>
    ready ? Effect.succeed(true) : Effect.as(create, true),
  );
  return { prepare, query, write };
});

export const d1StatesLayer = <E extends { readonly message: string }, R>(
  address: string,
  project: Effect.Effect<string, E, R>,
) =>
  Layer.effect(
    AbilityStates,
    Effect.gen(function* () {
      const context = yield* Effect.context<R>();
      const opened = yield* Effect.result(open(address));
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
              const { prepare, query, write } =
                yield* Effect.fromResult(opened);
              yield* prepare;
              const key = [group, ability];
              return {
                read: query(
                  "SELECT value,version FROM suco_cli_state WHERE scope=? AND ability=?",
                  key,
                ).pipe(
                  Effect.map(({ results: [row] }) => ({
                    text: Option.fromUndefinedOr(row?.value),
                    version: row?.version,
                  })),
                ),
                swap: Effect.fnUntraced(function* ({ version }, after) {
                  const value = Option.getOrUndefined(after);
                  if (version === undefined) {
                    return yield* write(
                      "INSERT INTO suco_cli_state(scope,ability,value) VALUES(?,?,?) ON CONFLICT(scope,ability) DO NOTHING",
                      [...key, Option.getOrThrow(after)],
                    );
                  }
                  return yield* value === undefined
                    ? write(
                        "DELETE FROM suco_cli_state WHERE scope=? AND ability=? AND version=?",
                        [...key, version],
                      )
                    : write(
                        "UPDATE suco_cli_state SET value=?,version=hex(randomblob(16)) WHERE scope=? AND ability=? AND version=?",
                        [value, ...key, version],
                      );
                }),
              };
            }),
          ),
      };
    }),
  );
