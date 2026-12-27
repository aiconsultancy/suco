import { DateTime, Effect, Schema } from "effect";
import {
  askEach,
  AzureFailed,
  findAccounts,
  inTime,
  makeAz,
} from "../_azure/index.ts";
import type { Account } from "../_azure/index.ts";
import { CompareAzureCosts } from "./contract.ts";

const { Finite, Literal, NullOr, optionalKey, String, Struct, Tuple } = Schema;
/** What it cost, the service, and the currency. */
const Rows = Schema.Array(Tuple([Finite, String, String]));
const Answer = Struct({
  properties: Struct({
    rows: Rows,
    // Suco does not read a second page, and no subscription has so many services.
    nextLink: optionalKey(NullOr(Literal(""))),
  }),
});
const DATASET = {
  granularity: "None",
  aggregation: { totalCost: { name: "PreTaxCost", function: "Sum" } },
  grouping: [{ type: "Dimension", name: "ServiceName" }],
};
type Rows = typeof Rows.Type;
/** In cents, and without a `-0`. Null if Azure gave no costs at all for this time. */
const sumOf = (
  rows: Rows,
  isAsked: (row: Rows[number]) => boolean = () => true,
) => {
  const sum = rows.filter(isAsked).reduce((all, [cost]) => all + cost, 0);
  return rows.length === 0 ? null : Number(sum.toFixed(2)) || 0;
};
const changeOf = ({
  thisMonth,
  lastMonth,
}: Readonly<Record<"thisMonth" | "lastMonth", number | null>>) =>
  Math.abs((thisMonth ?? 0) - (lastMonth ?? 0));
const monthUntil = (day: DateTime.Utc) => ({
  from: day.pipe(DateTime.startOf("month"), DateTime.formatIsoDateUtc),
  to: DateTime.formatIsoDateUtc(day),
});

export const CompareAzureCostsImplementation = CompareAzureCosts.implement(
  Effect.map(makeAz, (az) =>
    Effect.fn(function* ({ subscriptions }) {
      const accounts = yield* findAccounts(az, subscriptions);
      // The costs of a day can come 72 hours later.
      const last = (yield* DateTime.now).pipe(DateTime.subtract({ days: 4 }));
      const prior = last.pipe(DateTime.subtract({ months: 1 }));
      // For the 31st, this is the last day of a shorter month. Then both end on that day.
      const day = DateTime.getPartUtc(prior, "day");
      const thisMonth = monthUntil(last.pipe(DateTime.setPartsUtc({ day })));
      const lastMonth = monthUntil(prior);
      const costsIn = (id: string, { from, to }: typeof thisMonth) => {
        const url = `--url=/subscriptions/${id}/providers/Microsoft.CostManagement/query?api-version=2025-03-01`;
        return az(Answer, ["rest", url], {
          type: "ActualCost",
          timeframe: "Custom",
          timePeriod: { from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` },
          dataset: DATASET,
        }).pipe(Effect.map(({ properties }) => properties.rows));
      };
      const compare = Effect.fnUntraced(function* (account: Account) {
        const current = yield* costsIn(account.id, thisMonth);
        const previous = yield* costsIn(account.id, lastMonth);
        const all = [...current, ...previous];
        const services = new Set(all.map(([, service]) => service));
        const [currency = null, other] = new Set(all.map(([, , one]) => one));
        if (other !== undefined) {
          return yield* AzureFailed.make({
            reason: `Its costs are in ${currency} and in ${other}, so nobody can add them up`,
          });
        }
        return {
          ...account,
          currency,
          thisMonth: sumOf(current),
          lastMonth: sumOf(previous),
          services: Array.from(services, (service) => ({
            service,
            thisMonth: sumOf(current, ([, one]) => one === service),
            lastMonth: sumOf(previous, ([, one]) => one === service),
          })).toSorted((one, other) => changeOf(other) - changeOf(one)),
        };
      });
      const { answers, unreadable } = yield* askEach(accounts, compare);
      return { thisMonth, lastMonth, subscriptions: answers, unreadable };
    }, inTime),
  ),
);
