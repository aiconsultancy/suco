import { Effect } from "effect";
import { makeFindGuest, ProxmoxFailed } from "../../client/index.ts";
import { StartProxmoxGuest } from "./contract.ts";

export const StartProxmoxGuestLive = StartProxmoxGuest.live(
  Effect.gen(function* () {
    const findGuest = yield* makeFindGuest;

    return Effect.fn(function* (input) {
      const { guest, status, change } = yield* findGuest(input);
      if ((yield* status) === "running") {
        return { ...guest, changed: false };
      }
      const now = yield* change("create", "/status/start");
      return now === "running"
        ? { ...guest, changed: true }
        : yield* ProxmoxFailed.make({
            address: input.address,
            reason: `${guest.name} is ${now} after its start`,
          });
    });
  }),
);
