import { Effect, Option, Schema, SchemaGetter } from "effect";

/** Perl gives null for what it does not know. Here, the field is then not there. */
const optional = <S extends Schema.Top>(schema: S) =>
  schema.pipe(
    Schema.NullOr,
    Schema.optionalKey,
    Schema.decodeTo(schema.pipe(Schema.toType, Schema.optionalKey), {
      decode: SchemaGetter.transformOptional(
        Option.filter((value) => value !== null),
      ),
      encode: SchemaGetter.passthrough({ strict: false }),
    }),
  );

/** Perl gives a number as text if something has used it as text before. */
const Num = Schema.Union([Schema.Finite, Schema.FiniteFromString]);
const Int = Num.check(Schema.isInt());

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
