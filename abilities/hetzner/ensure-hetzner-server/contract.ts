import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { HETZNER_SECRETS, Server } from "../_hetzner/index.ts";

const { NonEmptyString, optionalKey } = Schema;

export class EnsureHetznerServer extends Ability("ensure-hetzner-server", {
  description:
    "Make sure that a server with this exact name exists in a Hetzner Cloud project, and wait until it is ready. It creates the server if there is none, which costs money each month, and changes nothing if the server exists already. It needs at least one SSH key, because it does not give a root password.",
  effect: "destroys",
  input: {
    name: NonEmptyString,
    serverType: NonEmptyString,
    image: NonEmptyString,
    location: NonEmptyString,
    sshKeys: Schema.NonEmptyArray(NonEmptyString),
    labels: optionalKey(Schema.Record(Schema.String, Schema.String)),
    userData: optionalKey(
      Schema.String.annotate({
        description:
          "Cloud-Init user data. Do not put secrets in it: the provider keeps it and each program on the server can read it",
      }),
    ),
    timeoutSeconds: optionalKey(
      Schema.Int.check(Schema.isGreaterThan(0)).annotate({
        description: "The most time to wait until it is ready. Default: 300",
      }),
    ),
  },
  output: {
    server: Server,
    changed: Schema.Boolean,
    typeMatches: Schema.Boolean.annotate({
      description: "False if the server that is there has another type",
    }),
  },
  errors: [SecretMissing, RequestFailed, RequestUncertain],
  secrets: HETZNER_SECRETS,
}) {}
