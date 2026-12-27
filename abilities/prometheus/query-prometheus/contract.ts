import { Schema } from "effect";
import { Ability } from "suco";
import { Labels, PROMETHEUS, Warnings } from "../_prometheus/index.ts";

const { Boolean, DateTimeUtcFromString, optionalKey, String } = Schema;
/** `annotate` would describe the time that Suco makes of it, and `suco show` does not have that. */
const time = (description: string) =>
  DateTimeUtcFromString.pipe(Schema.annotateEncoded({ description }));
const Point = Schema.Struct({ time: String, value: String });

export class QueryPrometheus extends Ability("query-prometheus", {
  description:
    'Run a PromQL query, now or over a time, such as `up == 0`. To find the name of a metric, ask `count by (__name__) ({__name__=~".*disk.*"})`. If `found` is 0, there was no value at that time, and this is also so if there is no such metric.',
  effect: "reads",
  input: {
    query: Schema.NonEmptyString,
    from: optionalKey(
      time(
        "For a time and not only one moment, such as 2026-12-26T20:00:00+01:00",
      ),
    ),
    to: optionalKey(time("Default: now")),
    step: optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "How far the points are apart, such as 15s. Default: a thousandth of the time. Nobody sees what is between two points, so for a long time ask for `max_over_time` too",
      }),
    ),
  },
  output: {
    series: Schema.Struct({
      labels: Labels,
      samples: Schema.Array(Point),
      thinned: Boolean.annotate({
        description: "True if `samples` has only some of the points",
      }),
      lowest: optionalKey(Point).annotate({ description: "Of all points" }),
      highest: optionalKey(Point),
    }).pipe(Schema.Array),
    found: Schema.Int,
    more: Boolean.annotate({ description: "True if more than 50 are found" }),
    step: optionalKey(String),
    warnings: Warnings,
  },
  ...PROMETHEUS,
}) {}
