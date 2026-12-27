import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { Certificate, LetsencryptFailed } from "../_letsencrypt/index.ts";

/**
 * Let's Encrypt can have made the certificate, but it is not here. It makes only a few for the same
 * names in a week, so look for the reason before you try again.
 */
export class LetsencryptUncertain extends Schema.TaggedError<LetsencryptUncertain>()(
  "LetsencryptUncertain",
  { reason: Schema.String },
) {}

/** Each is a part of the path of a file. */
const Name = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(
    /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/u,
    { description: "In lower case, as `shop.example.com` or `*.example.com`" },
  ),
);
/** With a name two times, `lego` gets a new certificate each time, because it counts the names. */
const Names = Schema.NonEmptyArray(Name).check(Schema.isUnique());

export class EnsureLetsencryptCertificate extends Ability(
  "ensure-letsencrypt-certificate",
  {
    description:
      "Get a TLS certificate of Let's Encrypt for one or more names, or renew it if it ends soon. It is only a test certificate, unless you set `production`: then browsers trust it, and everybody can read the names in a public list for ever. It needs the program `lego`, and accepts the terms of Let's Encrypt for the user.",
    effect: "destroys",
    input: {
      names: Names.annotate({
        description:
          "Exactly the names in it. The first is also that of the file",
      }),
      production: Schema.optionalKey(Schema.Boolean),
      webroot: Schema.optionalKey(
        Schema.NonEmptyString.annotate({
          description:
            "The folder that a web server gives at port 80 of each name. If not set, it uses the DNS of the user, or else port 80 of this computer",
        }),
      ),
    },
    output: {
      ...Certificate.fields,
      kind: Schema.Literals(["staging", "production", "other"]).annotate({
        description: "Which server made it. Browsers trust only `production`",
      }),
      key: Schema.String.annotate({ description: "The file of its key" }),
      changed: Schema.Boolean.annotate({
        description: "If true, each program that uses it has to load it again",
      }),
    },
    errors: [SecretMissing, LetsencryptFailed, LetsencryptUncertain],
    secrets: {
      LETSENCRYPT_DNS_TOKEN:
        "the key of the API of your DNS. Only if you set LETSENCRYPT_DNS",
    },
  },
) {}
