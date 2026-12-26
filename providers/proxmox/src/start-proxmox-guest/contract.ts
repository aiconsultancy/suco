import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import {
  GuestFields,
  GuestNotFound,
  OneGuest,
  ProxmoxFailed,
} from "../../client/index.ts";

export class StartProxmoxGuest extends Ability("start-proxmox-guest", {
  description:
    "Start a VM or container of a Proxmox VE cluster, and wait until it runs. Give its number or its exact name.",
  effect: "writes",
  input: { ...OneGuest },
  output: {
    ...GuestFields,
    changed: Schema.Boolean.annotate({
      description: "False if it was so already",
    }),
  },
  errors: [CommandFailed, GuestNotFound, ProxmoxFailed],
}) {}
