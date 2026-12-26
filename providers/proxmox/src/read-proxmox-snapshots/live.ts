import { Effect } from "effect";
import { makeFindGuest } from "../../client/index.ts";
import { ReadProxmoxSnapshots } from "./contract.ts";

export const ReadProxmoxSnapshotsLive = ReadProxmoxSnapshots.live(
  Effect.gen(function* () {
    const findGuest = yield* makeFindGuest;

    return Effect.fn(function* (input) {
      const { guest, snapshots } = yield* findGuest(input);
      return { ...guest, snapshots: yield* snapshots };
    });
  }),
);
