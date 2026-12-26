import { Schema } from "effect";
import { Ability } from "suco";

export class TracesUnreadable extends Schema.TaggedError<TracesUnreadable>()(
  "TracesUnreadable",
  { reason: Schema.String },
) {}

export const Span = Schema.Struct({
  name: Schema.String,
  service: Schema.String,
  depth: Schema.Int.annotate({
    description:
      "0 for the first one. A span is below the last one before it with a smaller depth",
  }),
  milliseconds: Schema.Number,
  error: Schema.optionalKey(Schema.String),
});

export class ReadTraces extends Ability("read-traces", {
  description:
    "What did a program do, how long did each part take, and what failed? Gives the latest OpenTelemetry traces of an Aspire dashboard that runs on this computer, each as a tree.",
  effect: "reads",
  input: {
    port: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
    ).annotate({
      description: "The one of the dashboard on this computer. 18888 if absent",
    }),
    trace: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[\da-f]{32}$/u)),
    ).annotate({ description: "Only the trace with this ID" }),
    onlyFailed: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
    ).annotate({ description: "5 if absent" }),
  },
  output: {
    total: Schema.Int.annotate({
      description:
        "The number of traces that fit, also those that are not here",
    }),
    traces: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        spanCount: Schema.Int,
        spans: Schema.Array(Span).annotate({ description: "The first 200" }),
      }),
    ),
  },
  errors: [TracesUnreadable],
  secrets: {
    ASPIRE_DASHBOARD_API_KEY:
      "the API key of the dashboard, if it needs one: its setting DASHBOARD__API__PRIMARYAPIKEY",
  },
}) {}
