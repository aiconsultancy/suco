import { Schema } from "effect";
import { Ability } from "suco";
import { Host } from "suco/hosts";

export class HostNotFound extends Schema.TaggedError<HostNotFound>()(
  "HostNotFound",
  { host: Schema.String, reason: Schema.String },
) {}

const Ports = Schema.Array(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
);

export class CheckTcpPorts extends Ability("check-tcp-ports", {
  description: "Which of these TCP ports of a host are open?",
  effect: "reads",
  input: {
    host: Host,
    ports: Ports.check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  },
  output: {
    open: Ports,
    closed: Ports.annotate({ description: "The host refused the connection" }),
    noAnswer: Ports.annotate({
      description: "Nobody knows. A firewall can be the reason",
    }),
  },
  errors: [HostNotFound],
}) {}
