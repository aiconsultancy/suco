import { Provider } from "suco";
import { InspectRunsLive } from "./src/inspect-runs/live.ts";
import { ReadResultsLive } from "./src/read-results/live.ts";

export { RunHistoryUnavailable } from "suco/runs";
export * from "./src/inspect-runs/contract.ts";
export * from "./src/read-results/contract.ts";
export { InspectRunsLive, ReadResultsLive };

/** Abilities that show what abilities did before: their runs and their kept results. */
export const provider = Provider("history", {
  abilities: [InspectRunsLive, ReadResultsLive],
});
