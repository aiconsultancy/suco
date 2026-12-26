import { Effect } from "effect";
import { makeFindGuest, ProxmoxFailed, quote } from "../_proxmox/index.ts";
import { CreateProxmoxSnapshot } from "./contract.ts";

export const CreateProxmoxSnapshotImplementation =
  CreateProxmoxSnapshot.implement(
    Effect.gen(function* () {
      const findGuest = yield* makeFindGuest;

      return Effect.fn(function* ({
        snapshot,
        description,
        withMemory = false,
        ...input
      }) {
        const { guest, change, snapshots } = yield* findGuest(input);
        if (withMemory && guest.kind === "container") {
          return yield* ProxmoxFailed.make({
            address: input.address,
            reason: `${guest.name} is a container, and only a snapshot of a VM can have its memory`,
          });
        }
        const args = [
          `--snapname ${snapshot}`,
          ...(description === undefined
            ? []
            : [`--description ${quote(description)}`]),
          ...(withMemory ? ["--vmstate 1"] : []),
        ];
        yield* change({
          method: "create",
          place: "/snapshot",
          args: args.join(" "),
        });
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
