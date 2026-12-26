import { Schema } from "effect";
import { Ability } from "suco";
import { Host } from "../../client/index.ts";

export class PingUnavailable extends Schema.TaggedError<PingUnavailable>()(
  "PingUnavailable",
  { reason: Schema.String },
) {}

export class PingHost extends Ability("ping-host", {
  description:
    "Send one ICMP ping to a host name or IP address and report whether it answered within 2 seconds.",
  effect: "reads",
  input: { host: Host },
  output: { host: Host, reachable: Schema.Boolean },
  errors: [PingUnavailable],
}) {}
