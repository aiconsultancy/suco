import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed } from "suco/http";
import { CLOUDFLARE_SECRETS } from "../_cloudflare/index.ts";

export const MOST = 200;

export class ReadCloudflareZones extends Ability("read-cloudflare-zones", {
  description:
    "Which domains does a Cloudflare account have, and are they active?",
  effect: "reads",
  input: {},
  output: {
    zones: Schema.Struct({
      name: Schema.String,
      status: Schema.optionalKey(Schema.String),
      paused: Schema.optionalKey(Schema.Boolean),
      nameServers: Schema.Array(Schema.String),
    }).pipe(Schema.Array),
    more: Schema.Boolean.annotate({
      description: `True if there are more than ${String(MOST)}`,
    }),
  },
  errors: [SecretMissing, RequestFailed],
  secrets: CLOUDFLARE_SECRETS,
}) {}
