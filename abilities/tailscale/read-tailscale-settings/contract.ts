import { Schema } from "effect";
import { Ability } from "suco";
import { TailscaleUnavailable } from "../_tailscale/index.ts";

export class ReadTailscaleSettings extends Ability("read-tailscale-settings", {
  description:
    "What are the exit node, the approved routes, the DNS settings and the Health warnings of this computer? It changes nothing.",
  effect: "reads",
  input: {},
  output: {
    exitNode: Schema.NullOr(
      Schema.Struct({
        name: Schema.String,
        online: Schema.Boolean,
      }),
    ).annotate({
      description:
        "The exit node in use. Null if this computer does not use one",
    }),
    routes: Schema.Array(Schema.String).annotate({
      description:
        "Subnet routes that an admin has approved for this computer, such as `192.0.2.0/24`",
    }),
    dns: Schema.Struct({
      magicDnsEnabled: Schema.Boolean,
      magicDnsSuffix: Schema.NullOr(Schema.String),
      tailscaleDns: Schema.Boolean.annotate({
        description: "True if the built-in DNS forwarder is enabled",
      }),
      searchDomains: Schema.Array(Schema.String),
      splitDns: Schema.Record(
        Schema.String,
        Schema.Array(Schema.String),
      ).annotate({
        description: "Domains that use their own resolvers, by domain",
      }),
      systemError: Schema.NullOr(Schema.String).annotate({
        description: "A DNS error of the system, if Tailscale reports one",
      }),
    }),
    warnings: Schema.Array(Schema.String).annotate({
      description: "The warnings in Health. Empty if there are none",
    }),
  },
  errors: [TailscaleUnavailable],
}) {}
