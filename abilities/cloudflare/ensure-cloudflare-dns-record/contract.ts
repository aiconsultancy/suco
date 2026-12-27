import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import {
  CLOUDFLARE_SECRETS,
  DnsRecord,
  RecordId,
  ZoneName,
} from "../_cloudflare/index.ts";

/** Nothing has changed. These have the same type, or Cloudflare does not allow them together. */
export class CloudflareConflict extends Schema.TaggedError<CloudflareConflict>()(
  "CloudflareConflict",
  { existing: Schema.Array(DnsRecord) },
) {}

const { optionalKey } = Schema;

export class EnsureCloudflareDnsRecord extends Ability(
  "ensure-cloudflare-dns-record",
  {
    description:
      "Make sure that a domain at Cloudflare has this DNS record. If the name has another one, it changes nothing and fails with its id. Then look at it, and set `replaces` or `beside`.",
    effect: "writes",
    input: {
      zone: ZoneName,
      type: Schema.Literals(["A", "AAAA", "CNAME", "MX", "TXT", "NS", "PTR"]),
      name: Schema.NonEmptyString.annotate({
        description: "The whole name, such as www.example.com",
      }),
      content: Schema.NonEmptyString,
      ttl: optionalKey(
        Schema.Int.annotate({
          description: "In seconds. Default: 1, which is automatic",
        }),
      ),
      proxied: optionalKey(Schema.Boolean),
      priority: optionalKey(
        Schema.Int.annotate({ description: "An MX needs it" }),
      ),
      comment: optionalKey(Schema.NonEmptyString),
      replaces: optionalKey(
        RecordId.annotate({
          description:
            "The id of the record to change. What you do not give here stays as it is",
        }),
      ),
      beside: optionalKey(
        Schema.Boolean.annotate({
          description: "Add one more, if the name has others of this type",
        }),
      ),
    },
    output: {
      changed: Schema.Boolean,
      record: DnsRecord,
      before: Schema.NullOr(DnsRecord).annotate({
        description: "What `replaces` has changed",
      }),
    },
    errors: [
      SecretMissing,
      RequestFailed,
      RequestUncertain,
      CloudflareConflict,
    ],
    secrets: CLOUDFLARE_SECRETS,
  },
) {}
