// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Array, Effect, Option, Order, Redacted, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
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
  startTimeUnixNano: Schema.BigIntFromString,
  endTimeUnixNano: Schema.BigIntFromString,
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

/** More would only fill the context of the agent. */
const MOST_SPANS = 200;

const treeOf = (spans: ReadonlyArray<FoundSpan>) => {
  const inOrder = Array.sortWith(
    spans,
    ({ startTimeUnixNano }) => startTimeUnixNano,
    Order.BigInt,
  );
  const known = new Set(spans.map(({ spanId }) => spanId));
  const below = Map.groupBy(inOrder, ({ parentSpanId = "" }) => parentSpanId);
  const waiting = new Set(inOrder);
  const from = (
    span: FoundSpan,
    depth: number,
  ): ReadonlyArray<typeof Span.Type> => {
    // Each program makes its own IDs, so two spans can have the same, or make a circle.
    if (!waiting.delete(span)) {
      return [];
    }
    const { name, service, spanId, status, attributes } = span;
    const time = span.endTimeUnixNano - span.startTimeUnixNano;
    const texts = [valueOf(attributes, "error.type"), status?.message];
    return [
      {
        name,
        service,
        depth,
        milliseconds: Number(time) / 1e6,
        ...(status?.code === ERROR && {
          error:
            texts.find((text) => text !== undefined && text !== "") ?? "failed",
        }),
      },
      ...(below.get(spanId) ?? []).flatMap((one) => from(one, depth + 1)),
    ];
  };
  // The parent can be in another program, which sends its spans later or never.
  const first = inOrder.filter(
    ({ parentSpanId = "" }) => !known.has(parentSpanId),
  );
  return [...first, ...inOrder].flatMap((span) => from(span, 0));
};

export const ReadTracesImplementation = ReadTraces.implement(
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const failed = (reason: string) => TracesUnreadable.make({ reason });

    const ask = Effect.fnUntraced(
      function* (request: HttpClientRequest.HttpClientRequest, one: boolean) {
        const response = yield* client.execute(request);
        return yield* HttpClientResponse.matchStatus(response, {
          401: () =>
            failed(
              "The dashboard needs a key. Set ASPIRE_DASHBOARD_API_KEY, or start it with ASPIRE_DASHBOARD_UNSECURED_ALLOW_ANONYMOUS=true",
            ),
          404: () =>
            one
              ? Effect.succeed<typeof Answer.Type>({})
              : failed("There is no Aspire dashboard on this port"),
          orElse: (other) =>
            HttpClientResponse.filterStatusOk(other).pipe(
              Effect.flatMap(HttpClientResponse.schemaBodyJson(Answer)),
            ),
        });
      },
      // `fetch` gives the key to the address that an answer sends it to.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeout("10 seconds"),
      Effect.catchTag(
        ["HttpClientError", "SchemaError", "TimeoutError"],
        ({ message }) => failed(message),
      ),
    );

    return Effect.fn(function* (input, { secrets }) {
      const { port = 18_888, trace, onlyFailed = false, limit = 5 } = input;
      const key = yield* Effect.option(secrets.ASPIRE_DASHBOARD_API_KEY);
      const path = trace === undefined ? "" : `/${trace}`;
      const request = HttpClientRequest.get(
        `http://127.0.0.1:${String(port)}/api/telemetry/traces${path}`,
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
      const answer = yield* ask(request, trace !== undefined);
      const traces = [
        ...Map.groupBy(spansIn(answer), ({ traceId }) => traceId),
      ].map(([id, spans]) => ({
        id,
        spanCount: spans.length,
        spans: treeOf(spans).slice(0, MOST_SPANS),
      }));
      return { total: answer.totalCount ?? traces.length, traces };
    });
  }),
);
