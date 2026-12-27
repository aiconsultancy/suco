// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Option, type Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { ifSet, SecretMissing } from "suco";
import { makeRead, RequestFailed } from "suco/http";

/** What each contract needs. */
export const PROMETHEUS = {
  errors: [SecretMissing, RequestFailed],
  secrets: { PROMETHEUS_TOKEN: "a bearer token, if your Prometheus needs one" },
} as const;

export const Labels = Schema.Record(Schema.String, Schema.String);
export const Warnings = Schema.Array(Schema.String).annotate({
  description:
    "What Prometheus says about its answer. A part of it can be missing",
});

/** Make a function that asks the API, and gives the `data` and the warnings of the answer. */
export const makeAsk = Effect.gen(function* () {
  const address = yield* Config.String("PROMETHEUS_URL").pipe(
    Config.withDefault(""),
  );
  const read = yield* makeRead;
  return Effect.fnUntraced(function* <A>(
    secret: Effect.Effect<Redacted.Redacted, SecretMissing>,
    path: string,
    data: Schema.Codec<A, unknown>,
    urlParams: Readonly<Record<string, string | undefined>> = {},
  ) {
    if (!/^https?:\/\//iu.test(address)) {
      return yield* RequestFailed.make({
        host: address,
        reason: "Set PROMETHEUS_URL, such as http://prometheus:9090",
      });
    }
    const url = `${address.replace(/\/+$/u, "")}/api/v1/${path}`;
    const request = HttpClientRequest.get(url, { urlParams });
    const token = Option.getOrUndefined(yield* ifSet(secret));
    const { warnings = [], ...reply } = yield* read(
      token ? HttpClientRequest.bearerToken(request, token) : request,
      Schema.fromJsonString(
        Schema.Struct({ data, warnings: Schema.optionalKey(Warnings) }),
      ),
    );
    return { data: reply.data, warnings };
  });
});
