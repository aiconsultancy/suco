import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed } from "suco/http";
import { DIGITALOCEAN_SECRETS, Droplet } from "../_digitalocean/index.ts";

export const MOST = 200;

export class ReadDigitalOceanDroplets extends Ability(
  "read-digitalocean-droplets",
  {
    description:
      "List the droplets of a DigitalOcean account with their state, size, region, addresses, tags and price for each month. It does not list GPU droplets.",
    effect: "reads",
    input: {},
    output: {
      droplets: Schema.Array(Droplet),
      more: Schema.Boolean.annotate({
        description: `True if there are more than ${String(MOST)}`,
      }),
    },
    errors: [SecretMissing, RequestFailed],
    secrets: DIGITALOCEAN_SECRETS,
  },
) {}
