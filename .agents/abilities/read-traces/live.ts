// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Option, Redacted, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
} from "effect/http";
import { ReadTraces, type Span, TracesUnreadable } from "./contract.ts";

const Attributes = Schema.Struct({
  key: Schema.String,
  value: Schema.Struct({ stringValue: Schema.optionalKey(Schema.String) }),
}).pipe(Schema.Array);
const hasAttributes = { attributes: Schema.optionalKey(Attributes) };

const RawSpan = Schema.Struct({
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.optionalKey(Schema.String),
  name: Schema.String,
  startTimeUnixNano: Schema.String,
  endTimeUnixNano: Schema.String,
  ...hasAttributes,
  status: Schema.optionalKey(
    Schema.Struct({
      code: Schema.optionalKey(Schema.Number),
      message: Schema.optionalKey(Schema.String),
    }),
  ),
});

/** The dashboard answers with `{}` if it has nothing. */
const Answer = Schema.Struct({
  data: Schema.optionalKey(
    Schema.Struct({
      resourceSpans: Schema.Array(
        Schema.Struct({
          resource: Schema.Struct(hasAttributes),
          scopeSpans: Schema.Array(
            Schema.Struct({ spans: Schema.Array(RawSpan) }),
          ),
        }),
      ),
    }),
  ),
  totalCount: Schema.optionalKey(Schema.Int),
});

const valueOf = (attributes: typeof Attributes.Type = [], name: string) =>
  attributes.find(({ key }) => key === name)?.value.stringValue;

const spansIn = ({ data }: typeof Answer.Type) =>
  (data?.resourceSpans ?? []).flatMap(({ resource, scopeSpans }) =>
    scopeSpans
      .flatMap(({ spans }) => spans)
      .map((span) => ({
        ...span,
        service: valueOf(resource.attributes, "service.name") ?? "unknown",
      })),
  );
type FoundSpan = ReturnType<typeof spansIn>[number];

const ERROR = 2;

const treeOf = (spans: ReadonlyArray<FoundSpan>) => {
  const inOrder = spans.toSorted((a, b) =>
    Number(BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano)),
  );
  const known = new Set(spans.map(({ spanId }) => spanId));
  const below = Map.groupBy(inOrder, ({ parentSpanId = "" }) =>
    // The parent can be in another program, which sends its spans later or never.
    known.has(parentSpanId) ? parentSpanId : "",
  );
  const from = (
    parent: string,
    depth: number,
  ): ReadonlyArray<typeof Span.Type> =>
    (below.get(parent) ?? []).flatMap((span) => [
      {
        name: span.name,
        service: span.service,
        depth,
        milliseconds:
          Number(
            BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano),
          ) / 1e6,
        ...(span.status?.code === ERROR && {
          error:
            valueOf(span.attributes, "error.type") ??
            span.status.message ??
            "failed",
        }),
      },
      ...from(span.spanId, depth + 1),
    ]);
  return from("", 0);
};

export const ReadTracesLive = ReadTraces.live(
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    return Effect.fn(function* (input, { secrets }) {
      const {
        dashboard = "http://127.0.0.1:18888",
        trace,
        onlyFailed = false,
        limit = 5,
      } = input;
      const failed = (reason: string) => TracesUnreadable.make({ reason });
      const key = yield* Effect.option(secrets.ASPIRE_DASHBOARD_API_KEY);
      const path = trace === undefined ? "" : `/${trace}`;
      const request = HttpClientRequest.get(
        `${dashboard.replace(/\/$/u, "")}/api/telemetry/traces${path}`,
      ).pipe(
        HttpClientRequest.setUrlParams({
          limit,
          ...(onlyFailed && { hasError: true }),
        }),
        HttpClientRequest.setHeaders(
          Option.match(key, {
            onNone: () => ({}),
            onSome: (value) => ({ "x-api-key": Redacted.value(value) }),
          }),
        ),
      );
      const answer = yield* Effect.gen(function* () {
        const response = yield* client.execute(request);
        if (response.status === 401) {
          return yield* failed(
            "The dashboard needs a key. Set ASPIRE_DASHBOARD_API_KEY, or start it with ASPIRE_DASHBOARD_UNSECURED_ALLOW_ANONYMOUS=true",
          );
        }
        return response.status === 404
          ? {}
          : yield* HttpIncomingMessage.schemaBodyJson(Answer)(response);
      }).pipe(
        Effect.timeout("10 seconds"),
        Effect.catchTag(
          ["HttpClientError", "SchemaError", "TimeoutError"],
          ({ message }) => failed(message),
        ),
      );
      const traces = [
        ...Map.groupBy(spansIn(answer), ({ traceId }) => traceId),
      ].map(([id, spans]) => ({ id, spans: treeOf(spans) }));
      return { total: answer.totalCount ?? traces.length, traces };
    });
  }),
);
