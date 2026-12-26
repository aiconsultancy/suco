import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { HostsFailed, SshHosts } from "suco/hosts";

const optional = Schema.optionalKey;

export const OpenPort = Schema.Struct({
  port: Schema.Int,
  address: Schema.String.annotate({
    description:
      "Where it listens. `*`, 0.0.0.0 and [::] mean each address of the computer, and 127.0.0.1 and [::1] mean only the computer itself",
  }),
  program: optional(Schema.String),
  pid: optional(Schema.Int),
});

export class ReadOpenPorts extends Ability("read-open-ports", {
  description:
    "Which TCP ports are open for connections on a computer, on which address, and which program has each? Of this computer, or of several over SSH at the same time. It asks the computer itself, so a firewall can still close a port for others.",
  effect: "reads",
  input: {
    hosts: SshHosts,
    sudo: optional(
      Schema.Boolean.annotate({
        description:
          "Ask as root, with a sudo that needs no password. Without it, the programs of other users have no name",
      }),
    ),
  },
  output: {
    systems: Schema.Array(
      Schema.Struct({ name: Schema.String, ports: Schema.Array(OpenPort) }),
    ),
    failed: HostsFailed,
  },
  errors: [CommandFailed],
}) {}
