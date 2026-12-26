import { Schema } from "effect";
import { SecretNotRead } from "../errors.ts";
import { Ability } from "../service.ts";

/**
 * Declare a secret reader: an ability that reads the secrets of the user from one kind of place.
 * If the value of a secret is an address with its `scheme`, such as `op://vault/item/field`, Suco
 * calls it when an ability uses that secret. Agents cannot call it, and no other ability can.
 */
export const SecretReader = <const Name extends string>(
  name: Name,
  options: {
    readonly description: string;
    /**
     * What an address starts with, in `a-z` and `0-9`: `op` for `op://…`, and `ref` also for
     * `ref+vault://…`.
     */
    readonly scheme: string;
  },
) =>
  Ability(name, {
    ...options,
    effect: "reads",
    input: { address: Schema.String },
    output: { secret: Schema.String },
    errors: [SecretNotRead],
  });
