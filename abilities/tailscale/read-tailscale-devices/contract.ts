import { Schema } from "effect";
import { Ability } from "suco";
import { TailscaleUnavailable } from "../_tailscale/index.ts";

const Time = Schema.NullOr(Schema.DateTimeUtcFromString);

export class ReadTailscaleDevices extends Ability("read-tailscale-devices", {
  description:
    "Which devices are in the tailnet of this computer, with their Tailscale addresses, system, whether they are online, when Tailscale last saw them, and whether their node key has ended or ends soon? It changes nothing.",
  effect: "reads",
  input: {
    expiringWithinDays: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 })).annotate(
        {
          description:
            "A node key that ends within this many days has `keyExpiringSoon` true. Default: 14",
        },
      ),
    ),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })).annotate(
        { description: "The most devices to give. Default: 100" },
      ),
    ),
  },
  output: {
    devices: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        dnsName: Schema.String,
        addresses: Schema.Array(Schema.String),
        system: Schema.String,
        online: Schema.Boolean,
        lastSeen: Time.annotate({
          description:
            "Null if Tailscale has no record, as for some that are online",
        }),
        keyExpiresAt: Time.annotate({
          description: "When its node key ends. Null if it does not end",
        }),
        keyExpired: Schema.Boolean,
        keyExpiringSoon: Schema.Boolean.annotate({
          description:
            "True if the key has expired or ends within `expiringWithinDays`",
        }),
        thisComputer: Schema.Boolean,
      }),
    ),
    found: Schema.Int.annotate({
      description: "How many devices are in the tailnet",
    }),
    more: Schema.Boolean.annotate({
      description: "True if `devices` leaves some out",
    }),
  },
  errors: [TailscaleUnavailable],
}) {}
