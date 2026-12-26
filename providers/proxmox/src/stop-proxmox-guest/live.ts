import { Effect } from "effect";
import { makeFindGuest, ProxmoxFailed } from "../../client/index.ts";
import { StopProxmoxGuest } from "./contract.ts";

const SECONDS = 180;

export const StopProxmoxGuestLive = StopProxmoxGuest.live(
  Effect.gen(function* () {
    const findGuest = yield* makeFindGuest;

    return Effect.fn(function* ({ force = false, ...input }) {
      const { guest, status, change } = yield* findGuest(input);
      if ((yield* status) === "stopped") {
        return { ...guest, changed: false };
      }
      const now = yield* change(
        "create",
        "/status/shutdown",
        `--timeout ${SECONDS}${force ? " --forceStop 1" : ""}`,
      );
      return now === "stopped"
        ? { ...guest, changed: true }
        : yield* ProxmoxFailed.make({
            address: input.address,
            reason: `${guest.name} is ${now} after its shutdown`,
          });
    });
  }),
);
