import { Effect, Schema } from "effect";
import { Flag, Int, NodeName, Num, optional } from "../../client/index.ts";

/** The names of the API are from its documentation, https://pve.proxmox.com/pve-docs/api-viewer. */

/** One of `/cluster/status`. */
const Status = Schema.Struct({
  type: Schema.String,
  name: Schema.String,
  ip: optional(Schema.String),
  quorate: optional(Flag),
});

/** One of `/cluster/resources`. */
export const Resource = Schema.Struct({
  type: Schema.String,
  node: optional(NodeName),
  name: optional(Schema.String),
  status: optional(Schema.String),
  vmid: optional(Int),
  template: optional(Flag),
  tags: optional(Schema.String),
  storage: optional(Schema.String),
  plugintype: optional(Schema.String),
  shared: optional(Flag),
  cpu: optional(Num),
  maxcpu: optional(Num),
  mem: optional(Int),
  maxmem: optional(Int),
  disk: optional(Int),
  maxdisk: optional(Int),
});

/** What the first script prints. */
export const Cluster = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.Array(Status),
    resources: Schema.Array(Resource),
  }),
);

const Addressed = Schema.Struct({
  "ip-address": optional(Schema.String),
});
/** `inet` has the length of the network too, as in `192.0.2.7/24`. */
const Interface = Schema.Struct({
  inet: optional(Schema.String),
  inet6: optional(Schema.String),
  "ip-addresses": Addressed.pipe(Schema.Array, optional),
});

/** The guest agent puts its answer in `result`, and a container does not. */
const Found = Schema.Union([
  Schema.Array(Interface),
  Schema.Struct({ result: Schema.Array(Interface) }),
]);

/**
 * What the second script prints. A guest that did not answer has null, and so has one with another
 * answer: the agent of a VM can also give an error, and that must not hide all other guests.
 */
export const Addresses = Schema.Struct({
  id: Schema.Int,
  found: Found.pipe(
    Schema.NullOr,
    Schema.catchDecoding(() => Effect.succeedSome(null)),
  ),
}).pipe(Schema.Array, Schema.fromJsonString);
