import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed } from "suco/http";
import { HETZNER_SECRETS, Server } from "../_hetzner/index.ts";

export const MOST = 200;

export class ReadHetznerServers extends Ability("read-hetzner-servers", {
  description:
    "List the servers of a Hetzner Cloud project with their state, type, location, addresses, labels and price for each month.",
  effect: "reads",
  input: {},
  output: {
    servers: Schema.Array(Server),
    more: Schema.Boolean.annotate({
      description: `True if there are more than ${String(MOST)}`,
    }),
  },
  errors: [SecretMissing, RequestFailed],
  secrets: HETZNER_SECRETS,
}) {}
