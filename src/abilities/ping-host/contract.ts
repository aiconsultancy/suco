import { Schema } from "effect";
import { Ability } from "../../ability/index.ts";

/** A host name or IP address. It cannot start with "-", so `ping` never reads it as an option. */
export const Host = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(/^[A-Za-z0-9:][A-Za-z0-9.:-]*$/u),
);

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
