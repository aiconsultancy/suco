import { Schema } from "effect";
import { AbilityEffect, AbilityName } from "../ability/index.ts";

/** What a repository has at its top, to say which abilities it shares. */
export const INDEX_FILE = "abilities.json";

/** The topic on GitHub of a repository that shares abilities. */
export const TOPIC = "suco-abilities";

/**
 * People and agents choose an ability by this text. A line break or another
 * control character could make it look like something else than a description.
 */
const Description = Schema.String.check(
  Schema.isMinLength(20, {
    message: "Its description is too short to choose it by",
  }),
  Schema.isMaxLength(600, {
    message: "Its description is too long: use at most 600 characters",
  }),
  Schema.isPattern(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, {
    message: "Its description has a line break or a control character",
  }),
);

/** A name can become a part of a text that an agent reads, so it has no other characters. */
const SecretName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_]\w{0,99}$/u, {
    message: "The name of a secret can have only letters, digits and _",
  }),
);

/** What others read about an ability before they add it. */
export const SharedAbility = Schema.Struct({
  name: AbilityName,
  description: Description,
  effect: AbilityEffect,
  /** The names of the secrets that it needs. */
  secrets: Schema.Array(SecretName).check(Schema.isMaxLength(20)),
});

export const SharedIndex = Schema.Struct({
  abilities: Schema.Array(SharedAbility),
});
