import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import {
  GuestFields,
  GuestNotFound,
  OneGuest,
  ProxmoxFailed,
  ProxmoxSnapshot,
  SnapshotName,
  SnapshotNotFound,
} from "../../client/index.ts";

export class RestoreProxmoxSnapshot extends Ability(
  "restore-proxmox-snapshot",
  {
    description:
      "Put a VM or container of a Proxmox VE cluster back to one of its snapshots. All that changed in it since then is lost. After that it is off, unless you set `start` or the snapshot has the memory of a VM.",
    effect: "destroys",
    input: {
      ...OneGuest,
      snapshot: SnapshotName,
      start: Schema.optionalKey(
        Schema.Boolean.annotate({ description: "Start it after that" }),
      ),
    },
    output: {
      ...GuestFields,
      snapshot: ProxmoxSnapshot,
      status: Schema.String,
    },
    errors: [CommandFailed, GuestNotFound, ProxmoxFailed, SnapshotNotFound],
  },
) {}
