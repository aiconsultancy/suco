import { Provider } from "suco";
import { InspectRunsImplementation } from "./src/inspect-runs/run.ts";
import { ReadResultsImplementation } from "./src/read-results/run.ts";

export { RunHistoryUnavailable } from "suco/runs";
export * from "./src/inspect-runs/contract.ts";
export * from "./src/read-results/contract.ts";
export { InspectRunsImplementation, ReadResultsImplementation };

/** Abilities that show what abilities did before: their runs and their kept results. */
export const provider = Provider("history", {
  abilities: [InspectRunsImplementation, ReadResultsImplementation],
});
