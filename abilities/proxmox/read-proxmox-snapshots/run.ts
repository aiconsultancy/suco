import { Effect } from "effect";
import { makeFindGuest } from "../_proxmox/index.ts";
import { ReadProxmoxSnapshots } from "./contract.ts";

export const ReadProxmoxSnapshotsImplementation =
  ReadProxmoxSnapshots.implement(
    Effect.gen(function* () {
      const findGuest = yield* makeFindGuest;

      return Effect.fn(function* (input) {
        const { guest, snapshots } = yield* findGuest(input);
        return { ...guest, snapshots: yield* snapshots };
      });
    }),
  );
