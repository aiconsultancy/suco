import { Schema } from "effect";
import { Ability } from "suco";
import { AwsFailed, PROFILE } from "../_aws/index.ts";

const { Array, Boolean, Finite, Literal, String, Struct } = Schema;
const Period = Struct({ from: String, to: String, total: Finite });

export const MOST = 50;

export class CompareAwsCosts extends Ability("compare-aws-costs", {
  description:
    "Did something in this AWS account become more expensive? Compares the costs of each service in this month with the same days of last month, in US dollars. AWS takes 0.01 US dollars for each call, and at most 0.05 if there are many services.",
  // It changes nothing, but it adds its price to the bill.
  effect: "writes",
  input: PROFILE,
  output: {
    account: String,
    region: Literal("all"),
    thisMonth: Period.annotate({
      description:
        "Until two days ago, because the costs of a day come late, or earlier if the month before was shorter. On the first two days of a month, this is the month before",
    }),
    lastMonth: Period,
    services: Array(
      Struct({ service: String, thisMonth: Finite, lastMonth: Finite }),
    ).annotate({ description: "The largest change comes first" }),
    found: Schema.Int,
    more: Boolean.annotate({
      description: `True if more than ${MOST}`,
    }),
  },
  errors: [AwsFailed],
}) {}
