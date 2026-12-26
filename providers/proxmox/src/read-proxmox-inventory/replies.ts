import { Schema } from "effect";

const optional = Schema.optionalKey;

/** The names of the API are from its documentation, https://pve.proxmox.com/pve-docs/api-viewer. */

/** Perl gives 1 or "1" for a yes, and newer versions give true. */
export const Flag = Schema.Union([
  Schema.Boolean,
  Schema.Literals([0, 1, "0", "1", ""]),
]);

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
  // It goes into a script.
  node: optional(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9.-]*$/u)),
  ),
  name: optional(Schema.String),
  status: optional(Schema.String),
  vmid: optional(Schema.Int),
  template: optional(Flag),
  tags: optional(Schema.String),
  storage: optional(Schema.String),
  plugintype: optional(Schema.String),
  shared: optional(Flag),
  cpu: optional(Schema.Finite),
  maxcpu: optional(Schema.Finite),
  mem: optional(Schema.Int),
  maxmem: optional(Schema.Int),
  disk: optional(Schema.Int),
  maxdisk: optional(Schema.Int),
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

/** What the second script prints. A guest that did not answer has null. */
export const Addresses = Schema.Struct({
  id: Schema.Int,
  found: Schema.NullOr(Found),
}).pipe(Schema.Array, Schema.fromJsonString);
