import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import {
  CLOUDFLARE_SECRETS,
  DnsRecord,
  RecordId,
  ZoneName,
} from "../_cloudflare/index.ts";

export class DeleteCloudflareDnsRecord extends Ability(
  "delete-cloudflare-dns-record",
  {
    description:
      "Delete one DNS record of a domain at Cloudflare, by its id. The answer has the record as it was, so that you can make it again.",
    effect: "destroys",
    input: { zone: ZoneName, recordId: RecordId },
    output: { before: DnsRecord },
    errors: [SecretMissing, RequestFailed, RequestUncertain],
    secrets: CLOUDFLARE_SECRETS,
  },
) {}
