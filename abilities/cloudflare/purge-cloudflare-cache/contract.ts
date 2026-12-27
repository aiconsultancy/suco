import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { CLOUDFLARE_SECRETS, ZoneName } from "../_cloudflare/index.ts";

const Urls = Schema.Array(
  Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/iu)),
);

export class PurgeCloudflareCache extends Ability("purge-cloudflare-cache", {
  description:
    "Ask Cloudflare to forget up to 30 addresses of a domain, so that visitors get the new files. It needs some seconds for that.",
  effect: "destroys",
  input: {
    zone: ZoneName,
    urls: Urls.check(Schema.isMinLength(1), Schema.isMaxLength(30)),
  },
  output: { requested: Urls },
  errors: [SecretMissing, RequestFailed, RequestUncertain],
  secrets: CLOUDFLARE_SECRETS,
}) {}
