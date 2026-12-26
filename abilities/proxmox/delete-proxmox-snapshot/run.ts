import { Effect } from "effect";
import {
  findSnapshot,
  makeFindGuest,
  ProxmoxFailed,
} from "../_proxmox/index.ts";
import { DeleteProxmoxSnapshot } from "./contract.ts";

export const DeleteProxmoxSnapshotImplementation =
  DeleteProxmoxSnapshot.implement(
    Effect.gen(function* () {
      const findGuest = yield* makeFindGuest;

      return Effect.fn(function* ({ snapshot, ...input }) {
        const { guest, change, snapshots } = yield* findGuest(input);
        const deleted = yield* findSnapshot(yield* snapshots, snapshot);
        yield* change({ method: "delete", place: `/snapshot/${snapshot}` });
        const isLeft = (yield* snapshots).some(({ name }) => name === snapshot);
        return isLeft
          ? yield* ProxmoxFailed.make({
              address: input.address,
              reason: `${guest.name} still has the snapshot ${snapshot}`,
            })
          : { ...guest, deleted };
      });
    }),
  );
