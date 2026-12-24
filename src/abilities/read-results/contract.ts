import { Schema } from "effect";
import {
  Ability,
  AbilityReference,
  KeptResult,
  StateUnavailable,
} from "../../ability/index.ts";

export class ReadResults extends Ability("read-results", {
  description:
    "Read what an ability returned before in this project, with the input and the time of each call, oldest first. Use it to compare with an earlier result, or to not do the same work again. Gives the last result, or the last ones if you set `limit`. Only an ability with `keepResults` in its contract keeps them.",
  effect: "reads",
  input: {
    ability: AbilityReference,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    ),
  },
  output: { results: Schema.Array(KeptResult) },
  errors: [StateUnavailable],
}) {}
