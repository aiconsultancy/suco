import { DateTime, Effect, Option, Schema, Stream } from "effect";
import { AwsFailed, inTime, makeConnect } from "../_aws/index.ts";
import { CompareAwsCosts, MOST } from "./contract.ts";

/** The only place that Cost Explorer has. */
const HOME = "us-east-1";
const MOST_PAGES = 5;

const { FiniteFromString, Literal, NullOr, String, Struct } = Schema;
const Page = Struct({
  days: Struct({
    day: String,
    costs: Struct({
      service: String,
      amount: FiniteFromString,
      unit: Literal("USD"),
    }).pipe(Schema.Array),
  }).pipe(Schema.Array),
  next: NullOr(String),
});
const QUERY =
  "{days: ResultsByTime[].{day: TimePeriod.Start, costs: Groups[].{service: Keys[0], amount: Metrics.UnblendedCost.Amount, unit: Metrics.UnblendedCost.Unit}}, next: NextPageToken}";

interface Cost {
  readonly day: string;
  readonly amount: number;
}
type Period = ReturnType<typeof monthUntil>;
const sumIn = (costs: ReadonlyArray<Cost>, { from, to }: Period) => {
  const inside = costs.filter(({ day }) => from <= day && day <= to);
  const rounded = Number(
    inside.reduce((sum, one) => sum + one.amount, 0).toFixed(2),
  );
  return rounded === 0 ? 0 : rounded;
};

const monthUntil = (day: DateTime.Utc) => ({
  from: day.pipe(DateTime.startOf("month"), DateTime.formatIsoDateUtc),
  to: DateTime.formatIsoDateUtc(day),
});

const changeOf = (one: { thisMonth: number; lastMonth: number }) =>
  Math.abs(one.thisMonth - one.lastMonth);

export const CompareAwsCostsImplementation = CompareAwsCosts.implement(
  Effect.map(makeConnect, (connect) =>
    Effect.fn(function* ({ profile }) {
      const { account, ask } = yield* connect(profile, HOME);
      const now = yield* DateTime.now;
      const last = DateTime.subtract(now, { days: 2 });
      const prior = DateTime.subtract(last, { months: 1 });
      // For the 31st, this is the last day of a shorter month. Then both end on that day.
      const day = DateTime.getPartUtc(prior, "day");
      const end = DateTime.setPartsUtc(last, { day });
      const current = monthUntil(end);
      const previous = monthUntil(prior);
      const exclusive = DateTime.add(end, { days: 1 }).pipe(
        DateTime.formatIsoDateUtc,
      );
      const pages = yield* Stream.paginate("", (token) =>
        ask({
          region: HOME,
          command: "ce get-cost-and-usage --no-paginate",
          query: QUERY,
          answer: Page,
          input: {
            TimePeriod: { Start: previous.from, End: exclusive },
            Granularity: "DAILY",
            Metrics: ["UnblendedCost"],
            GroupBy: [{ Type: "DIMENSION", Key: "SERVICE" }],
            // The account that pays for others also sees their costs.
            Filter: {
              Dimensions: { Key: "LINKED_ACCOUNT", Values: [account] },
            },
            ...(token === "" ? {} : { NextPageToken: token }),
          },
        }).pipe(
          Effect.map((page) => [[page], Option.fromNullOr(page.next)] as const),
        ),
      ).pipe(Stream.take(MOST_PAGES), Stream.runCollect);
      if (pages.at(-1)?.next) {
        return yield* AwsFailed.make({
          reason: `Cost Explorer has more than ${MOST_PAGES} pages, and each one costs money`,
          account,
          region: HOME,
        });
      }
      const costs = pages.flatMap(({ days }) =>
        days.flatMap(({ day, costs }) => costs.map((one) => ({ ...one, day }))),
      );
      const services = Array.from(
        Map.groupBy(costs, ({ service }) => service),
        ([service, all]) => ({
          service,
          thisMonth: sumIn(all, current),
          lastMonth: sumIn(all, previous),
        }),
      ).toSorted((a, b) => changeOf(b) - changeOf(a));
      return {
        account,
        region: "all" as const,
        thisMonth: { ...current, total: sumIn(costs, current) },
        lastMonth: { ...previous, total: sumIn(costs, previous) },
        services: services.slice(0, MOST),
        found: services.length,
        more: services.length > MOST,
      };
    }, inTime),
  ),
);
