import { Schema } from "effect";
import { Ability } from "suco";
import { Host } from "suco/hosts";
import {
  TailscaleDeviceNotFound,
  TailscaleUnavailable,
} from "../_tailscale/index.ts";

export class CheckTailscaleConnection extends Ability(
  "check-tailscale-connection",
  {
    description:
      "Does this computer reach one device in its tailnet, directly or through a relay, and how fast? It changes nothing.",
    effect: "reads",
    input: {
      host: Host.annotate({
        description:
          "The name or Tailscale address of the device, as in the result of `read-tailscale-devices`",
      }),
      pings: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ minimum: 1, maximum: 10 }),
        ).annotate({ description: "The most pings to send. Default: 3" }),
      ),
      timeoutSeconds: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ minimum: 1, maximum: 60 }),
        ).annotate({
          description: "The most time to wait for each ping. Default: 5",
        }),
      ),
    },
    output: {
      reachable: Schema.Boolean,
      direct: Schema.Boolean.annotate({
        description:
          "True if the last answer came directly, not through a relay",
      }),
      relay: Schema.NullOr(Schema.String).annotate({
        description:
          "How it relays when not direct, such as `DERP(nyc)`. Null when direct or unreachable",
      }),
      latencyMs: Schema.NullOr(Schema.Finite).annotate({
        description:
          "Round-trip time of the last answer in milliseconds. Null if there was none",
      }),
      replies: Schema.Int.annotate({
        description: "How many pings got an answer",
      }),
      reason: Schema.NullOr(Schema.String).annotate({
        description:
          "The text of Tailscale when the device did not answer. Null if it answered",
      }),
    },
    errors: [TailscaleUnavailable, TailscaleDeviceNotFound],
  },
) {}
