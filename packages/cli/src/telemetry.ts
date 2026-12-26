// oxlint-disable effecttsgo/unstable-api-usage -- it is the OpenTelemetry of Effect, and the Effect version is pinned
import { Cause, Config, ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import {
  OtlpLogger,
  OtlpSerialization,
  OtlpTracer,
} from "effect/observability";
import { version } from "suco/package.json";

/** All that a span can say. Others can have an address, a path or a text of the user. */
const PUBLIC: ReadonlyArray<string> = [
  "error.type",
  "gen_ai.operation.name",
  "gen_ai.tool.name",
  "http.request.method",
  "http.response.status_code",
  "suco.ability.effect",
];

/** The span without texts. An error has its name, and not its message or its stack. */
const withoutTexts = (span: OtlpTracer.OtlpSpan): OtlpTracer.OtlpSpan => {
  const shown = span.attributes.filter(({ key }) => PUBLIC.includes(key));
  const error = span.events
    .flatMap(({ attributes }) => attributes)
    .find(({ key }) => key === "exception.type");
  return {
    ...span,
    attributes:
      error === undefined || shown.some(({ key }) => key === "error.type")
        ? shown
        : [...shown, { key: "error.type", value: error.value }],
    events: [],
    status: { code: span.status.code },
  };
};

const withPrivacy = Layer.effect(
  OtlpSerialization.OtlpSerialization,
  OtlpSerialization.OtlpSerialization.pipe(
    Effect.map((serialization) => ({
      ...serialization,
      traces: ({ resourceSpans }: OtlpTracer.TraceData) =>
        serialization.traces({
          resourceSpans: resourceSpans.map(({ scopeSpans, ...resource }) => ({
            ...resource,
            scopeSpans: scopeSpans.map(({ spans, ...scope }) => ({
              ...scope,
              spans: spans.map(withoutTexts),
            })),
          })),
        }),
    })),
  ),
);

/** The exporter tries again without a word, so this is what says why nothing arrives. */
const clientLayer = Layer.effect(
  HttpClient.HttpClient,
  HttpClient.HttpClient.pipe(
    Effect.map(
      HttpClient.tapError((error) =>
        Effect.logDebug("The telemetry did not arrive", error),
      ),
    ),
  ),
).pipe(Layer.provide(FetchHttpClient.layer));

/** A command waits this long, in milliseconds, for a collector that does not answer. */
const PATIENCE = ConfigProvider.fromUnknown({
  OTEL_EXPORTER_OTLP_TIMEOUT: "500",
});

const RESOURCE = { serviceName: "suco", serviceVersion: version };

/**
 * Send traces and logs, if the standard variables of OpenTelemetry say so. Suco works without
 * them, so what is wrong with them is a warning.
 */
export const telemetryLayer = Config.String("OTEL_EXPORTER_OTLP_PROTOCOL").pipe(
  Config.withDefault("http/protobuf"),
  Effect.map((protocol) =>
    Layer.mergeAll(
      OtlpTracer.layerFromConfig({ resource: RESOURCE }),
      OtlpLogger.layerFromConfig({ resource: RESOURCE }),
    ).pipe(
      Layer.provide(withPrivacy),
      Layer.provide(
        protocol === "http/json"
          ? OtlpSerialization.layerJson
          : OtlpSerialization.layerProtobuf,
      ),
      Layer.provide(clientLayer),
      Layer.provide(ConfigProvider.layerAdd(PATIENCE)),
    ),
  ),
  Layer.unwrap,
  Layer.catchCause((cause) =>
    Layer.effectDiscard(
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Suco sends no telemetry", cause),
    ),
  ),
);
