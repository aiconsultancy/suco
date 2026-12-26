import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import {
  GuestFields,
  GuestNotFound,
  OneGuest,
  ProxmoxFailed,
  ProxmoxSnapshot,
} from "../../client/index.ts";

export class ReadProxmoxSnapshots extends Ability("read-proxmox-snapshots", {
  description:
    "List the snapshots of a VM or container of a Proxmox VE cluster, oldest first. It changes nothing.",
  effect: "reads",
  input: { ...OneGuest },
  output: { ...GuestFields, snapshots: Schema.Array(ProxmoxSnapshot) },
  errors: [CommandFailed, GuestNotFound, ProxmoxFailed],
}) {}
