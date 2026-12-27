import { Schema } from "effect";
import { Ability } from "suco";
import { Certificate, LetsencryptFailed } from "../_letsencrypt/index.ts";

export class ReadLetsencryptCertificates extends Ability(
  "read-letsencrypt-certificates",
  {
    description:
      "When do the TLS certificates in a folder of this computer end, and for which names are they? Reads those of `ensure-letsencrypt-certificate`, or those in another folder, such as `/etc/letsencrypt/live` of certbot. It never gives a private key.",
    effect: "reads",
    input: {
      folder: Schema.optionalKey(
        Schema.NonEmptyString.annotate({
          description: "With the folders in it. If not set, that of the user",
        }),
      ),
    },
    output: {
      certificates: Schema.Array(Certificate).annotate({
        description:
          "At most 200, and those that end first come first. It has none of the authorities",
      }),
      found: Schema.Int,
      ofAuthorities: Schema.Int.annotate({
        description:
          "How many it left out, because they belong to an authority, as in `chain.pem`",
      }),
      more: Schema.Boolean.annotate({
        description: "True if one of the two lists had more than 200",
      }),
      unreadable: Schema.Array(Schema.String).annotate({
        description:
          "Why it could not look at a file or a folder, so a certificate can be missing here",
      }),
    },
    errors: [LetsencryptFailed],
  },
) {}
