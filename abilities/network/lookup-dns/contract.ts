import { Schema } from "effect";
import { Ability } from "suco";

/** Suco did not ask, because the name or the server is wrong. */
export class DnsLookupFailed extends Schema.TaggedError<DnsLookupFailed>()(
  "DnsLookupFailed",
  { reason: Schema.String },
) {}

export const TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "CAA"] as const;
const Type = Schema.Literals(TYPES);
export const MOST = 50;

export class LookupDns extends Ability("lookup-dns", {
  description:
    "Which DNS records does a domain have? It says for each type if there are none, or if no server gave an answer.",
  effect: "reads",
  input: {
    domain: Schema.NonEmptyString.annotate({
      description: "Such as example.com. Other alphabets work too",
    }),
    types: Schema.NonEmptyArray(Type)
      .annotate({ description: "Default: all of them" })
      .pipe(Schema.optionalKey),
    server: Schema.NonEmptyString.annotate({
      description:
        "The IP address of the server to ask, such as 1.1.1.1 or [::1]:53. It must look up names for others. Default: that of this computer",
    }).pipe(Schema.optionalKey),
  },
  output: {
    records: Schema.Struct({
      type: Type,
      values: Schema.String.pipe(Schema.Array, Schema.NullOr).annotate({
        description:
          "Empty if a server said that there are none. Null if nobody knows, and then `problem` says why",
      }),
      more: Schema.Boolean.annotate({
        description: `True if there are more than ${String(MOST)}`,
      }),
      problem: Schema.optionalKey(Schema.String),
    }).pipe(Schema.Array),
  },
  errors: [DnsLookupFailed],
}) {}
