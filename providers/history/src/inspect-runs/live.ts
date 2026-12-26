import { Effect } from "effect";
import { RunLog } from "suco/runs";
import { InspectRuns } from "./contract.ts";

export const InspectRunsLive = InspectRuns.live(
  Effect.gen(function* () {
    const log = yield* RunLog;

    return (query) => log.recent(query).pipe(Effect.map((runs) => ({ runs })));
  }),
);
