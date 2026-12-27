import { Schema } from "effect";
import { Ability } from "suco";
import { AzureFailed, LOOKED, WHERE } from "../_azure/index.ts";

const { Array, Finite, NullOr, String, Struct } = Schema;
const Period = Struct({ from: String, to: String });
const COSTS = { thisMonth: NullOr(Finite), lastMonth: NullOr(Finite) };

export class CompareAzureCosts extends Ability("compare-azure-costs", {
  description:
    "Did something in these Azure subscriptions become more expensive? Compares the costs of each service in this month with the same days of last month, in the currency of the subscription. A month is null if Azure gave no costs for these days: nothing cost money, or it does not have the costs of this kind of subscription. If both are null, so is `currency`. It does not say which resource costs more.",
  effect: "reads",
  input: WHERE,
  output: {
    ...LOOKED,
    thisMonth: Period.annotate({
      description:
        "Until four days ago, because the costs of a day come late, or earlier if the month before was shorter. On the first four days of a month, this is the month before",
    }),
    lastMonth: Period,
    subscriptions: Array(
      Struct({
        id: String,
        name: String,
        currency: NullOr(String),
        ...COSTS,
        services: Array(Struct({ service: String, ...COSTS })).annotate({
          description: "The largest change comes first",
        }),
      }),
    ),
  },
  errors: [AzureFailed],
}) {}
