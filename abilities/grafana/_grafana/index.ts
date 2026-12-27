// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, type Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import type { SecretMissing } from "suco";
import { makeRead, makeWrite, RequestFailed } from "suco/http";

export const GRAFANA_SECRETS = {
  GRAFANA_TOKEN:
    "a token of a service account, from Administration > Users and access > Service accounts",
};
export const Labels = Schema.Record(Schema.String, Schema.String);
export const ALERTMANAGER = "/api/alertmanager/grafana/api/v2";
const Alerts = Schema.Array(
  Schema.Struct({
    labels: Labels,
    startsAt: Schema.String,
    status: Schema.Struct({ state: Schema.String }),
  }),
);
export const Existing = Schema.Struct({
  meta: Schema.Struct({
    url: Schema.String,
    version: Schema.Int,
    folderUid: Schema.String,
    provisioned: Schema.Boolean,
  }),
  dashboard: Schema.JsonObject,
});

/** Make a function that gives the calls of the API for a token. */
export const makeGrafana = Effect.gen(function* () {
  const address = yield* Config.String("GRAFANA_URL").pipe(
    Config.withDefault(""),
  );
  const read = yield* makeRead;
  const write = yield* makeWrite;
  return Effect.fnUntraced(function* (
    secret: Effect.Effect<Redacted.Redacted, SecretMissing>,
  ) {
    if (!/^https?:\/\//iu.test(address)) {
      return yield* RequestFailed.make({
        host: address,
        reason: "Set GRAFANA_URL, such as https://grafana.example.com",
      });
    }
    const token = yield* secret;
    const complete = (request: HttpClientRequest.HttpClientRequest) =>
      request.pipe(
        HttpClientRequest.prependUrl(address.replace(/\/+$/u, "")),
        HttpClientRequest.bearerToken(token),
      );
    const get = <A>(
      path: string,
      reply: Schema.Codec<A, unknown>,
      urlParams: Readonly<Record<string, string | undefined>> = {},
    ) =>
      read(
        complete(HttpClientRequest.get(path, { urlParams })),
        Schema.fromJsonString(reply),
      );
    return {
      get,
      post: <A>(path: string, body: unknown, reply: Schema.Codec<A, unknown>) =>
        write(
          HttpClientRequest.post(path).pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
            complete,
          ),
          Schema.fromJsonString(reply),
        ),
      dashboard: (uid: string) =>
        get(`/api/dashboards/uid/${encodeURIComponent(uid)}`, Existing),
      /** Also those that are silenced. */
      alerts: get(`${ALERTMANAGER}/alerts`, Alerts),
      /** What Grafana gives starts with the path of its address, if it has one. */
      linkTo: (path: string) => URL.parse(path, address)?.href ?? path,
    };
  });
});
