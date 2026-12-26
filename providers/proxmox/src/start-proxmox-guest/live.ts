import { Effect } from "effect";
import { makeFindGuest } from "../../client/index.ts";
import { StartProxmoxGuest } from "./contract.ts";

export const StartProxmoxGuestLive = StartProxmoxGuest.live(
  Effect.gen(function* () {
    const findGuest = yield* makeFindGuest;

    return Effect.fn(function* (input) {
      const { guest, status, change } = yield* findGuest(input);
      if ((yield* status) === "running") {
        return { ...guest, changed: false };
      }
      yield* change({
        method: "create",
        place: "/status/start",
        until: "running",
      });
      return { ...guest, changed: true };
    });
  }),
);
