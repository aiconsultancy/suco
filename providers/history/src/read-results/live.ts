import { Effect } from "effect";
import { keptResults } from "suco";
import { ReadResults } from "./contract.ts";

export const ReadResultsLive = ReadResults.live(
  Effect.gen(function* () {
    const resultsOf = yield* keptResults;

    return ({ ability, limit = 1 }) =>
      resultsOf(ability).pipe(
        Effect.map((results) => ({ results: results.slice(-limit) })),
      );
  }),
);
