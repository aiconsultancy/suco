import { Effect } from "effect";
import { findSnapshot, makeFindGuest } from "../_proxmox/index.ts";
import { RestoreProxmoxSnapshot } from "./contract.ts";

export const RestoreProxmoxSnapshotImplementation =
  RestoreProxmoxSnapshot.implement(
    Effect.gen(function* () {
      const findGuest = yield* makeFindGuest;

      return Effect.fn(function* ({ snapshot, start = false, ...input }) {
        const { guest, change, snapshots } = yield* findGuest(input);
        const found = yield* findSnapshot(yield* snapshots, snapshot);
        const status = yield* change({
          method: "create",
          place: `/snapshot/${snapshot}/rollback`,
          ...(start ? { args: "--start 1", until: "running" as const } : {}),
        });
        return { ...guest, snapshot: found, status };
      });
    }),
  );
