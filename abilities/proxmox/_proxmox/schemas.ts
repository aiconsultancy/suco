import { Option, Schema, SchemaGetter, Struct } from "effect";
import { SshHost } from "suco/hosts";

/** Perl gives null for a value that it does not know. Here, the field is then missing. */
export const optional = <S extends Schema.Top>(schema: S) =>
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
export const Num = Schema.Union([Schema.Finite, Schema.FiniteFromString]);
export const Int = Num.check(Schema.isInt());

/** Perl gives 1 or "1" for a yes, and newer versions give true. */
export const Flag = Schema.Union([
  Schema.Boolean,
  Schema.Literals([0, 1, "0", "1", ""]),
]);
export const isYes = (flag: typeof Flag.Type = false) => Number(flag) === 1;

/** A script contains this name, so it has no other characters. */
export const NodeName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9.-]*$/u),
);

/** A node of the cluster, over SSH. It passes requests on to the other nodes. */
export const ProxmoxHost = Schema.Struct({
  ...Struct.omit(SshHost.fields, ["name"]),
  sudo: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "If the user is not root: ask as root, with a sudo that needs no password",
    }),
  ),
});
export type ProxmoxHost = typeof ProxmoxHost.Type;

/** What each ability for one guest takes. */
export const OneGuest = {
  ...ProxmoxHost.fields,
  guest: Schema.Union([Schema.Int, Schema.NonEmptyString]).annotate({
    description:
      "The number of the VM or container, or its exact name if only one has it",
  }),
};

/** Which guest it was. */
export const GuestFields = {
  id: Schema.Int,
  name: Schema.String,
  node: Schema.String,
  kind: Schema.Literals(["container", "vm"]),
};

/** Proxmox reserves these names. */
const RESERVED = ["current", "pending", "vzdump"];
export const SnapshotName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_-]{1,39}$/u, {
    description: "Letters, digits, `_` and `-`, such as `before-upgrade`",
  }),
  Schema.makeFilter((name) => !RESERVED.includes(name.toLowerCase()), {
    message: "Proxmox uses this name itself",
  }),
);

export const ProxmoxSnapshot = Schema.Struct({
  name: Schema.String,
  time: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(Schema.String),
  withMemory: Schema.Boolean,
});
