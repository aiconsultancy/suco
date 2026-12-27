import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput } from "suco/hosts";
import { access, Unit } from "../_linux/index.ts";

export class EnsureLinuxService extends Ability("ensure-linux-service", {
  description:
    "Make one exact systemd service active or inactive and set whether it starts at boot. Verify both settings and leave an already matching service alone.",
  effect: "destroys",
  errors: [CommandFailed],
  input: {
    ...access,
    service: Unit,
    enabled: Schema.Boolean,
    running: Schema.Boolean,
  },
  output: hostsOutput({
    changed: Schema.Boolean,
    matched: Schema.Boolean,
    activeState: Schema.String,
    unitFileState: Schema.String,
  }),
}) {}
