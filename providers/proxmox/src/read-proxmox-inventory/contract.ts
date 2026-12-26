import { Schema, Struct } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { SshHost } from "suco/hosts";

const optional = Schema.optionalKey;

/** Bytes. A guest that is off uses no memory. */
const Usage = Schema.Struct({ used: Schema.Int, total: Schema.Int });
/** How much of its CPUs it uses, from 0 to 1. */
const Load = Schema.Finite;

export const ProxmoxNode = Schema.Struct({
  name: Schema.String,
  online: Schema.Boolean,
  address: optional(Schema.String),
  cpus: optional(Schema.Finite),
  cpuLoad: optional(Load),
  memory: optional(Usage),
  disk: optional(Usage),
});

export const ProxmoxGuest = Schema.Struct({
  id: Schema.Int,
  node: Schema.String,
  kind: Schema.Literals(["container", "vm"]),
  name: Schema.String,
  /** Such as `running` or `stopped`. */
  status: Schema.String,
  template: Schema.Boolean,
  tags: Schema.Array(Schema.String),
  cpus: optional(Schema.Finite),
  cpuLoad: optional(Load),
  memory: optional(Usage),
  diskBytes: optional(Schema.Int),
  addresses: Schema.Array(Schema.String)
    .annotate({
      description:
        "Its IP addresses, if you asked for them, it runs, and Proxmox knows them",
    })
    .pipe(optional),
});

export const ProxmoxStorage = Schema.Struct({
  name: Schema.String,
  node: Schema.String,
  kind: optional(Schema.String),
  shared: Schema.Boolean,
  status: Schema.String,
  disk: optional(Usage),
});

export class ProxmoxFailed extends Schema.TaggedError<ProxmoxFailed>()(
  "ProxmoxFailed",
  { address: Schema.String, reason: Schema.String },
) {}

export class ReadProxmoxInventory extends Ability("read-proxmox-inventory", {
  description:
    "List the nodes, VMs, containers and storages of a Proxmox VE cluster, with their state, size and load. Asks one node over SSH, and changes nothing.",
  effect: "reads",
  input: {
    ...Struct.omit(SshHost.fields, ["name"]),
    sudo: optional(
      Schema.Boolean.annotate({
        description:
          "If the user is not root: ask as root, with a sudo that needs no password",
      }),
    ),
    addresses: optional(
      Schema.Boolean.annotate({
        description:
          "Also ask each guest that runs for its IP addresses. A VM needs the QEMU guest agent",
      }),
    ),
  },
  output: {
    cluster: Schema.NullOr(
      Schema.Struct({ name: Schema.String, quorate: Schema.Boolean }),
    ).annotate({ description: "Null for a node without a cluster" }),
    nodes: Schema.Array(ProxmoxNode),
    guests: Schema.Array(ProxmoxGuest),
    storages: Schema.Array(ProxmoxStorage),
  },
  errors: [CommandFailed, ProxmoxFailed],
}) {}
