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

export class DeleteProxmoxSnapshot extends Ability("delete-proxmox-snapshot", {
  description:
    "Delete a snapshot of a VM or container of a Proxmox VE cluster. The guest itself stays as it is, but nobody can go back to that snapshot.",
  effect: "destroys",
  input: { ...OneGuest, snapshot: SnapshotName },
  output: { ...GuestFields, deleted: ProxmoxSnapshot },
  errors: [CommandFailed, GuestNotFound, ProxmoxFailed, SnapshotNotFound],
}) {}
