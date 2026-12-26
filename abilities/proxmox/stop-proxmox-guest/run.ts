import { Effect } from "effect";
import { makeFindGuest } from "../_proxmox/index.ts";
import { StopProxmoxGuest } from "./contract.ts";

const SECONDS = 180;

export const StopProxmoxGuestImplementation = StopProxmoxGuest.implement(
  Effect.gen(function* () {
    const findGuest = yield* makeFindGuest;

    return Effect.fn(function* ({ force = false, ...input }) {
      const { guest, status, change } = yield* findGuest(input);
      if ((yield* status) === "stopped") {
        return { ...guest, changed: false };
      }
      yield* change({
        method: "create",
        place: "/status/shutdown",
        args: `--timeout ${SECONDS}${force ? " --forceStop 1" : ""}`,
        until: "stopped",
      });
      return { ...guest, changed: true };
    });
  }),
);
