import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { HETZNER_SECRETS } from "../_hetzner/index.ts";

export class DeleteHetznerServer extends Ability("delete-hetzner-server", {
  description:
    "Delete a Hetzner Cloud server by its exact name and id, which must belong to the same server, and wait until it is gone. Everything on the server is lost. A server with delete protection stays.",
  effect: "destroys",
  input: {
    name: Schema.NonEmptyString,
    id: Schema.Int.check(Schema.isGreaterThan(0)),
    timeoutSeconds: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThan(0)).annotate({
        description: "The most time to wait until it is gone. Default: 120",
      }),
    ),
  },
  output: { id: Schema.Int, name: Schema.String, deleted: Schema.Boolean },
  errors: [SecretMissing, RequestFailed, RequestUncertain],
  secrets: HETZNER_SECRETS,
}) {}
