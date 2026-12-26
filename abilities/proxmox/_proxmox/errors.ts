import { Schema } from "effect";

export class ProxmoxFailed extends Schema.TaggedError<ProxmoxFailed>()(
  "ProxmoxFailed",
  { address: Schema.String, reason: Schema.String },
) {}

export class SnapshotNotFound extends Schema.TaggedError<SnapshotNotFound>()(
  "SnapshotNotFound",
  { snapshot: Schema.String, snapshots: Schema.Array(Schema.String) },
) {}

/** No guest has this number or name, or more than one has it. */
export class GuestNotFound extends Schema.TaggedError<GuestNotFound>()(
  "GuestNotFound",
  { guest: Schema.String, guests: Schema.Array(Schema.String) },
) {}
