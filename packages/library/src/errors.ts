import { Schema } from "effect";

/** A folder does not have an ability that Suco can use. */
export class AbilityNotLoaded extends Schema.TaggedError<AbilityNotLoaded>()(
  "AbilityNotLoaded",
  { folder: Schema.String, reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

/** Nothing was added from this repository. */
export class AbilitiesNotAdded extends Schema.TaggedError<AbilitiesNotAdded>()(
  "AbilitiesNotAdded",
  { repository: Schema.String, reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

/** Nothing was trusted, because a person must confirm the code in these folders. */
export class TrustNotConfirmed extends Schema.TaggedError<TrustNotConfirmed>()(
  "TrustNotConfirmed",
  { folders: Schema.Array(Schema.String), next: Schema.String },
) {}

/** The abilities of a repository are not ready for other people. */
export class AbilitiesNotShared extends Schema.TaggedError<AbilitiesNotShared>()(
  "AbilitiesNotShared",
  { problems: Schema.Array(Schema.String) },
) {}

/** A folder does not have an event service that Suco can use. */
export class ServiceNotLoaded extends Schema.TaggedError<ServiceNotLoaded>()(
  "ServiceNotLoaded",
  { folder: Schema.String, reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

/** No event service was added from this source. */
export class ServiceNotAdded extends Schema.TaggedError<ServiceNotAdded>()(
  "ServiceNotAdded",
  { source: Schema.String, reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}
