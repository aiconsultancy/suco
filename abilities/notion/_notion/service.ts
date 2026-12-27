// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, type Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { makeRead, RequestFailed } from "suco/http";
import { OnlyId } from "./properties.ts";

/** Since this version, a list has only the title of each page if `filter_properties` does not name more. */
const VERSION = "2026-12-01";
const SHARE =
  "Mostly this means that nobody shared it with your connection. Open it in Notion, and choose ••• > Connections > Add connection. That shares all pages below it too. Or it is not of this kind: `read-notion-page` takes a page, and `query-notion-database` a database";
export const LAST_CHANGED = {
  timestamp: "last_edited_time",
  direction: "descending",
};

/** Make a function that gives the calls of the API for a token. */
export const makeNotion = Effect.gen(function* () {
  const address = yield* Config.String("NOTION_API_URL").pipe(
    Config.withDefault("https://api.notion.com"),
  );
  const read = yield* makeRead;

  return (token: Redacted.Redacted) => {
    const ask = <A>(
      request: HttpClientRequest.HttpClientRequest,
      reply: Schema.Codec<A, unknown>,
    ) =>
      read(
        request.pipe(
          HttpClientRequest.prependUrl(`${address.replace(/\/+$/u, "")}/v1`),
          HttpClientRequest.setHeader("notion-version", VERSION),
          HttpClientRequest.bearerToken(token),
        ),
        Schema.fromJsonString(reply),
      ).pipe(
        Effect.catchIf(
          ({ status }) => status === 404,
          ({ host, reason }) =>
            RequestFailed.make({
              host,
              status: 404,
              reason: `${reason}. ${SHARE}`,
            }),
        ),
      );

    return {
      get: <A>(path: string, reply: Schema.Codec<A, unknown>) =>
        ask(HttpClientRequest.get(path), reply),
      /** A part of a list, with a POST that changes nothing. */
      list: <A extends object>(
        path: string,
        body: Readonly<Record<string, unknown>>,
        item: Schema.Codec<A, unknown>,
        filter_properties: ReadonlyArray<string> = [],
      ) =>
        ask(
          HttpClientRequest.post(path, {
            urlParams: { filter_properties },
          }).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
          Schema.Struct({
            results: Schema.Array(Schema.Union([item, OnlyId])),
            has_more: Schema.Boolean,
            next_cursor: Schema.NullOr(Schema.String),
            request_status: Schema.optionalKey(
              Schema.Struct({ type: Schema.String }),
            ),
          }),
        ).pipe(
          Effect.map((reply) => ({
            results: reply.results.filter((one) => typeof one !== "string"),
            unreadable: reply.results.filter((one) => typeof one === "string"),
            // After 10,000 results, only `request_status` says that there are more.
            more: reply.has_more || reply.request_status?.type === "incomplete",
            next: reply.next_cursor,
          })),
        ),
    };
  };
});
