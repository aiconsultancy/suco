// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, type Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { makeRead, makeWrite, RequestFailed } from "suco/http";
import { Definitions, NotionMismatch, OnlyId, Words } from "./properties.ts";

const { String, Struct } = Schema;
/** Since this version, a list has only the title of each page if `filter_properties` does not name more. */
const VERSION = "2026-12-01";
const HINTS: Readonly<Record<number, string>> = {
  403: ". The connection can need more capabilities: Read content, Insert content to add a page, and Update content for a change or more text. Its owner sets them under Configuration in https://app.notion.com/developers/connections",
  404: ". Mostly this means that nobody shared it with your connection. Open it in Notion, and choose ••• > Connections > Add connection. That shares all pages below it too. Or it is not of this kind: some abilities take a page, and `query-notion-database` a database",
};
/** Without this, Notion tells all who follow the page, or whom the change names. */
export const notifications = { mode: "silent" };
export const LAST_CHANGED = {
  timestamp: "last_edited_time",
  direction: "descending",
};

const Database = Struct({
  data_sources: Schema.Array(Struct({ id: String, name: String })),
});
export const DataSource = Struct({ title: Words, properties: Definitions });
/** There is nothing of this kind with the ID, but there can be something else. */
export const isOther = (error: NotionMismatch | RequestFailed) =>
  "status" in error && (error.status === 404 || error.status === 400);
const explain = ({ host, status = 0, reason }: RequestFailed) =>
  RequestFailed.make({
    host,
    ...(status > 0 && { status }),
    reason: `${reason}${HINTS[status] ?? ""}`,
  });

/** Make a function that gives the calls of the API for a token. */
export const makeNotion = Effect.gen(function* () {
  const address = yield* Config.String("NOTION_API_URL").pipe(
    Config.withDefault("https://api.notion.com"),
  );
  const read = yield* makeRead;
  const write = yield* makeWrite;

  return (token: Redacted.Redacted) => {
    const complete = (request: HttpClientRequest.HttpClientRequest) =>
      request.pipe(
        HttpClientRequest.prependUrl(`${address.replace(/\/+$/u, "")}/v1`),
        HttpClientRequest.setHeader("notion-version", VERSION),
        HttpClientRequest.bearerToken(token),
      );
    const ask = <A>(
      request: HttpClientRequest.HttpClientRequest,
      reply: Schema.Codec<A, unknown>,
    ) =>
      read(complete(request), Schema.fromJsonString(reply)).pipe(
        Effect.mapError(explain),
      );
    const get = <A>(path: string, reply: Schema.Codec<A, unknown>) =>
      ask(HttpClientRequest.get(path), reply);

    return {
      get,
      change: <A>(
        method: "POST" | "PATCH",
        path: string,
        body: unknown,
        reply: Schema.Codec<A, unknown>,
      ) =>
        write(
          HttpClientRequest.make(method)(path).pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
            complete,
          ),
          Schema.fromJsonString(reply),
        ).pipe(
          Effect.mapError((why) =>
            why._tag === "RequestFailed" ? explain(why) : why,
          ),
        ),
      /** An address has the ID of a database, and the rows are in its data sources. */
      source: Effect.fnUntraced(function* (id: string) {
        const { data_sources } = yield* get(`/databases/${id}`, Database).pipe(
          Effect.catchIf(isOther, () =>
            Effect.succeed({ data_sources: [{ id, name: "" }] }),
          ),
        );
        const [only] = data_sources;
        if (only === undefined || data_sources.length > 1) {
          return yield* NotionMismatch.make({
            reason: `The connection can see ${data_sources.length} data sources in this database, and not one. If it only shows another database, give the address of that one. If not, give the ID of one of these: ${data_sources.map((one) => `${one.name} (${one.id})`).join(", ")}`,
          });
        }
        const about = yield* get(`/data_sources/${only.id}`, DataSource);
        return { ...about, id: only.id };
      }),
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
          Struct({
            results: Schema.Array(Schema.Union([item, OnlyId])),
            has_more: Schema.Boolean,
            next_cursor: Schema.NullOr(String),
            request_status: Schema.optionalKey(Struct({ type: String })),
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
