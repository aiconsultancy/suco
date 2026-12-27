import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed } from "suco/http";
import {
  CLOUDFLARE_SECRETS,
  DnsRecord,
  Name,
  ZoneName,
} from "../_cloudflare/index.ts";

export const MOST = 500;

export class ReadCloudflareDnsRecords extends Ability(
  "read-cloudflare-dns-records",
  {
    description:
      "Which DNS records does a domain have at Cloudflare? Of all names, or of one.",
    effect: "reads",
    input: {
      zone: ZoneName,
      name: Schema.optionalKey(Name),
      type: Schema.optionalKey(Schema.NonEmptyString),
    },
    output: {
      records: Schema.Array(DnsRecord),
      more: Schema.Boolean.annotate({
        description: `True if there are more than ${String(MOST)}`,
      }),
    },
    errors: [SecretMissing, RequestFailed],
    secrets: CLOUDFLARE_SECRETS,
  },
) {}
