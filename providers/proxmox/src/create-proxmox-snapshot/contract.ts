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
} from "../../client/index.ts";

export class CreateProxmoxSnapshot extends Ability("create-proxmox-snapshot", {
  description:
    "Make a snapshot of a VM or container of a Proxmox VE cluster, for example before an upgrade. It is on the same disk as the guest, so it is no backup.",
  effect: "writes",
  input: {
    ...OneGuest,
    snapshot: SnapshotName,
    description: Schema.optionalKey(
      Schema.String.annotate({ description: "What it is for" }),
    ),
    withMemory: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Only for a VM that runs: keep its memory too, so that it goes on from there",
      }),
    ),
  },
  output: { ...GuestFields, snapshot: ProxmoxSnapshot },
  errors: [CommandFailed, GuestNotFound, ProxmoxFailed],
}) {}
