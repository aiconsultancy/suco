import { Effect } from "effect";
import { makeFindGuest, ProxmoxFailed, quote } from "../../client/index.ts";
import { CreateProxmoxSnapshot } from "./contract.ts";

export const CreateProxmoxSnapshotLive = CreateProxmoxSnapshot.live(
  Effect.gen(function* () {
    const findGuest = yield* makeFindGuest;

    return Effect.fn(function* ({
      snapshot,
      description,
      withMemory = false,
      ...input
    }) {
      const { guest, change, snapshots } = yield* findGuest(input);
      const args = [
        `--snapname ${snapshot}`,
        ...(description === undefined
          ? []
          : [`--description ${quote(description)}`]),
        ...(withMemory ? ["--vmstate 1"] : []),
      ];
      yield* change("create", "/snapshot", args.join(" "));
      const made = (yield* snapshots).find(({ name }) => name === snapshot);
      return made === undefined
        ? yield* ProxmoxFailed.make({
            address: input.address,
            reason: `Proxmox has no snapshot ${snapshot} of ${guest.name} after it made one`,
          })
        : { ...guest, snapshot: made };
    });
  }),
);
