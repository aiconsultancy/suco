import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { DIGITALOCEAN_SECRETS, Droplet } from "../_digitalocean/index.ts";

const { NonEmptyString, optionalKey } = Schema;
const NameOrId = Schema.Union([
  NonEmptyString,
  Schema.Int.check(Schema.isGreaterThan(0)),
]);

/** DigitalOcean allows more than one droplet with a name. This deletes none of them. */
export class DigitalOceanNameConflict extends Schema.TaggedError<DigitalOceanNameConflict>()(
  "DigitalOceanNameConflict",
  { ids: Schema.Array(Schema.Int), reason: Schema.String },
) {}

export class EnsureDigitalOceanDroplet extends Ability(
  "ensure-digitalocean-droplet",
  {
    description:
      "Make sure that a droplet with this exact name exists in a DigitalOcean account, and wait until it is active. It creates the droplet if there is none, which costs money each month, and changes nothing if one exists. If more than one droplet has the name, it changes nothing and fails with DigitalOceanNameConflict.",
    effect: "destroys",
    input: {
      name: NonEmptyString,
      size: NonEmptyString,
      image: NameOrId,
      region: NonEmptyString,
      sshKeys: Schema.NonEmptyArray(NameOrId),
      tags: NonEmptyString.pipe(Schema.Array, optionalKey),
      userData: optionalKey(
        Schema.String.annotate({
          description:
            "Cloud-Init user data. Do not put secrets in it: the provider keeps it and each program on the server can read it",
        }),
      ),
      timeoutSeconds: optionalKey(
        Schema.Int.check(Schema.isGreaterThan(0)).annotate({
          description: "The most time to wait until it is ready. Default: 300",
        }),
      ),
    },
    output: {
      droplet: Droplet,
      changed: Schema.Boolean,
      sizeMatches: Schema.Boolean.annotate({
        description: "False if the droplet that is there has another size",
      }),
    },
    errors: [
      SecretMissing,
      RequestFailed,
      RequestUncertain,
      DigitalOceanNameConflict,
    ],
    secrets: DIGITALOCEAN_SECRETS,
  },
) {}
