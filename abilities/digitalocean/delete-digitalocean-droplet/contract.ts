import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { DIGITALOCEAN_SECRETS } from "../_digitalocean/index.ts";

export class DeleteDigitalOceanDroplet extends Ability(
  "delete-digitalocean-droplet",
  {
    description:
      "Delete a DigitalOcean droplet by its exact name and id, which must belong to the same droplet, and wait until it is gone. Everything on the droplet is lost.",
    effect: "destroys",
    input: {
      name: Schema.NonEmptyString,
      id: Schema.Int.check(Schema.isGreaterThan(0)),
      timeoutSeconds: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThan(0)).annotate({
          description: "The most time to wait until it is gone. Default: 120",
        }),
      ),
    },
    output: { id: Schema.Int, name: Schema.String, deleted: Schema.Boolean },
    errors: [SecretMissing, RequestFailed, RequestUncertain],
    secrets: DIGITALOCEAN_SECRETS,
  },
) {}
