import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import {
  GuestFields,
  GuestNotFound,
  OneGuest,
  ProxmoxFailed,
} from "../../client/index.ts";

export class StopProxmoxGuest extends Ability("stop-proxmox-guest", {
  description:
    "Shut down a VM or container of a Proxmox VE cluster, and wait until it is off. What it does for others is then not there. With `force`, a guest that does not stop by itself loses what it has not written.",
  effect: "destroys",
  input: {
    ...OneGuest,
    force: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Turn it off if it has not stopped after 3 minutes. Proxmox always does that if HA manages the guest",
      }),
    ),
  },
  output: {
    ...GuestFields,
    changed: Schema.Boolean.annotate({
      description: "False if it was so already",
    }),
  },
  errors: [CommandFailed, GuestNotFound, ProxmoxFailed],
}) {}
