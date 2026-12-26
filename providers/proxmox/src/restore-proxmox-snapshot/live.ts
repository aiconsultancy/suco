import { Effect } from "effect";
import { findSnapshot, makeFindGuest } from "../../client/index.ts";
import { RestoreProxmoxSnapshot } from "./contract.ts";

export const RestoreProxmoxSnapshotLive = RestoreProxmoxSnapshot.live(
  Effect.gen(function* () {
    const findGuest = yield* makeFindGuest;

    return Effect.fn(function* ({ snapshot, start = false, ...input }) {
      const { guest, change, snapshots } = yield* findGuest(input);
      const found = yield* findSnapshot(yield* snapshots, snapshot);
      const status = yield* change(
        "create",
        `/snapshot/${snapshot}/rollback`,
        start ? "--start 1" : "",
      );
      return { ...guest, snapshot: found, status };
    });
  }),
);
