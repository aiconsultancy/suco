import { Array, DateTime, Duration, Effect, Order, Schema } from "effect";
import { Labels, makeAsk } from "../_prometheus/index.ts";
import { QueryPrometheus } from "./contract.ts";

const MOST_SERIES = 50;
const MOST_POINTS = 30;

const { Json, Literal, Literals, optionalKey, Struct, Union } = Schema;
/** The time in seconds, and the value. */
const Sample = Schema.Tuple([Schema.Finite, Schema.String]);
/** A `vector` has one value of each series, and a `matrix` has those of a time. */
const Series = Struct({
  metric: Labels,
  value: optionalKey(Sample),
  values: optionalKey(Schema.Array(Sample)),
  histogram: optionalKey(Json),
  histograms: optionalKey(Json),
}).check(
  Schema.makeFilter(({ value, values, histogram, histograms }) => {
    if ((histogram ?? histograms) !== undefined) {
      return "This is a native histogram. Ask for a number of it, such as histogram_avg(…) or histogram_quantile(0.95, …)";
    }
    return (value ?? values) !== undefined || "This series has no value";
  }),
);
const LIST = { result: Schema.Array(Series) };
const Data = Union([
  Struct({ resultType: Literal("vector"), ...LIST }),
  Struct({ resultType: Literal("matrix"), ...LIST }),
  Struct({ resultType: Literals(["scalar", "string"]), result: Sample }),
]);

/** A thousandth of the time. Prometheus refuses more than 11,000 points. */
const stepFor = (from: DateTime.Utc, to: DateTime.Utc) => {
  const seconds = from.pipe(DateTime.distance(to), Duration.toSeconds);
  return `${String(Math.max(1, Math.ceil(seconds / 1000)))}s`;
};

const pointOf = ([seconds, value]: typeof Sample.Type) => ({
  time: DateTime.formatIso(DateTime.makeUnsafe(Math.round(seconds * 1000))),
  value,
});
/** It can also be `NaN`, `+Inf` or `-Inf`. */
const numberOf = ([, value]: typeof Sample.Type) =>
  Number(value.replace("Inf", "Infinity"));

const summaryOf = (all: ReadonlyArray<typeof Sample.Type>) => {
  const numbers = all.filter((one) => !Number.isNaN(numberOf(one)));
  const sorted = Array.sortWith(numbers, numberOf, Order.Number);
  const [lowest, highest] = [sorted[0], sorted.at(-1)];
  const every = Math.ceil(all.length / MOST_POINTS);
  return {
    // With the last one, because that is the newest.
    samples: all
      .filter((_, index) => (all.length - 1 - index) % every === 0)
      .map(pointOf),
    thinned: every > 1,
    ...(lowest && { lowest: pointOf(lowest) }),
    ...(highest && { highest: pointOf(highest) }),
  };
};

export const QueryPrometheusImplementation = QueryPrometheus.implement(
  Effect.map(makeAsk, (ask) =>
    Effect.fn(function* ({ query, from, to, step: given }, { secrets }) {
      const end = to ?? (yield* DateTime.now);
      const step = from && (given ?? stepFor(from, end));
      const { data, warnings } = yield* from
        ? ask(secrets.PROMETHEUS_TOKEN, "query_range", Data, {
            query,
            start: DateTime.formatIso(from),
            end: DateTime.formatIso(end),
            step,
          })
        : ask(secrets.PROMETHEUS_TOKEN, "query", Data, {
            query,
            time: to && DateTime.formatIso(to),
          });
      const all: ReadonlyArray<typeof Series.Type> =
        data.resultType === "vector" || data.resultType === "matrix"
          ? data.result
          : [{ metric: {}, value: data.result }];
      const series = all.map(({ metric, value, values = [] }) => ({
        labels: metric,
        ...(value
          ? { samples: [pointOf(value)], thinned: false }
          : summaryOf(values)),
      }));
      return {
        series: series.slice(0, MOST_SERIES),
        found: series.length,
        more: series.length > MOST_SERIES,
        ...(step !== undefined && { step }),
        warnings,
      };
    }),
  ),
);
