import { Schema } from "effect";
import { Ability } from "suco";

export const Certificate = Schema.Struct({
  names: Schema.Array(Schema.String),
  issuer: Schema.String,
  ends: Schema.String,
  daysLeft: Schema.Int.annotate({ description: "Below 0 if it has ended" }),
  problem: Schema.optionalKey(
    Schema.String.annotate({ description: "Why a browser refuses it" }),
  ),
});

export class CheckWebsite extends Ability("check-website", {
  description:
    "Does a website answer, how fast, and when does its TLS certificate end? For the certificate, it can also be a port with TLS that does not speak HTTP, such as https://mail.example.com:465.",
  effect: "reads",
  input: {
    url: Schema.String.check(
      Schema.isMaxLength(2048),
      Schema.isPattern(/^https?:\/\/\S+$/iu),
    ),
  },
  output: {
    ok: Schema.Boolean.annotate({
      description:
        "True if the status is 200 to 299, and a browser accepts the certificate",
    }),
    status: Schema.NullOr(Schema.Int),
    redirects: Schema.Array(Schema.String).annotate({
      description: "Where it sent Suco. The last one gave the status",
    }),
    durationMs: Schema.Int,
    certificate: Schema.NullOr(Certificate).annotate({
      description:
        "Of the last address, or of one before it if a browser refuses that. Null for http, or if Suco could not get it",
    }),
    problem: Schema.optionalKey(
      Schema.String.annotate({ description: "Why there is no status" }),
    ),
  },
}) {}
