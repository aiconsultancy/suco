import { Schema } from "effect";

export class AbilityNotFound extends Schema.TaggedError<AbilityNotFound>()(
  "AbilityNotFound",
  { ability: Schema.String, available: Schema.Array(Schema.String) },
) {}

/** The catalogue cannot register an ability. */
export class AbilityRejected extends Schema.TaggedError<AbilityRejected>()(
  "AbilityRejected",
  { ability: Schema.String, reason: Schema.String },
) {}
