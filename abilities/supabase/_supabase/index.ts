// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, type Redacted, Schema, Struct } from "effect";
import { HttpClientRequest, type UrlParams } from "effect/http";
import { SecretMissing } from "suco";
import { makeRead, RequestFailed } from "suco/http";
import { hide } from "./clean.ts";

const { String } = Schema;

/** What each contract needs. */
export const SUPABASE = {
  errors: [SecretMissing, RequestFailed],
  secrets: {
    SUPABASE_ACCESS_TOKEN:
      "a personal access token, from https://supabase.com/dashboard/account/tokens",
  },
} as const;
export const project = String.check(Schema.isPattern(/^[a-z]{20}$/u)).annotate({
  description: "Its `ref`, which has 20 letters and is in its address",
});
export const Project = Schema.Struct({
  ref: String,
  name: String,
  organization_slug: String,
  region: String,
  status: String,
  database: Schema.Struct({ version: String }),
});

/** Make a function that gives the one which reads from the API with a token. */
export const makeSupabase = Effect.gen(function* () {
  const address = yield* Config.String("SUPABASE_API_URL").pipe(
    Config.withDefault("https://api.supabase.com"),
  );
  const read = yield* makeRead;

  return (token: Redacted.Redacted) =>
    <A>(
      path: string,
      reply: Schema.Codec<A, unknown>,
      urlParams: UrlParams.Input = {},
    ) =>
      read(
        HttpClientRequest.get(path, { urlParams }).pipe(
          HttpClientRequest.prependUrl(address.replace(/\/+$/u, "")),
          HttpClientRequest.bearerToken(token),
        ),
        Schema.fromJsonString(reply),
      ).pipe(
        // The reason can have a part of the answer, such as a line of a log.
        Effect.mapError((why) =>
          RequestFailed.make(Struct.evolve(why, { reason: hide })),
        ),
      );
});
