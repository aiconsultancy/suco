import { Schema } from "effect";

/** JSON given to an ability does not match its input Schema. */
export class InvalidAbilityInput extends Schema.TaggedError<InvalidAbilityInput>()(
  "InvalidAbilityInput",
  { ability: Schema.String, issue: Schema.String },
) {}

/** An ability failed with one of its declared errors, encoded as JSON. */
export class AbilityFailed extends Schema.TaggedError<AbilityFailed>()(
  "AbilityFailed",
  { ability: Schema.String, error: Schema.Json },
) {}

/** A defect: code called or implemented an ability against its own contract. */
export class AbilityContractViolation extends Schema.TaggedError<AbilityContractViolation>()(
  "AbilityContractViolation",
  {
    ability: Schema.String,
    part: Schema.Literals(["input", "output", "error"]),
    issue: Schema.String,
  },
) {}

/** A secret reader did not get the secret. The reason must not have a part of it. */
export class SecretNotRead extends Schema.TaggedError<SecretNotRead>()(
  "SecretNotRead",
  { reason: Schema.String },
) {}

/** The user did not set a secret that an ability needs, or Suco cannot read it. */
export class SecretMissing extends Schema.TaggedError<SecretMissing>()(
  "SecretMissing",
  {
    secret: Schema.String,
    /** The user set it, but Suco cannot read it. */
    isSet: Schema.Boolean,
    reason: Schema.String,
  },
) {}
