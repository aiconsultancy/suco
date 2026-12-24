import { Effect } from "effect";
import { RunLog } from "../../runs/service.ts";
import { InspectRuns } from "./contract.ts";

export const InspectRunsLive = InspectRuns.live(
  Effect.gen(function* () {
    const log = yield* RunLog;

    return ({ ability }) =>
      log.recent(ability).pipe(Effect.map((runs) => ({ runs })));
  }),
);
