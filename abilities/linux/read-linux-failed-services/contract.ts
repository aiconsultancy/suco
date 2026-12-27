import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput } from "suco/hosts";
import { access } from "../_linux/index.ts";

export const MOST = 5;

export class ReadLinuxFailedServices extends Ability(
  "read-linux-failed-services",
  {
    description:
      "List failed systemd services on this computer or over SSH and read the end of their current boot logs. Logs can contain secrets. Read them only when needed and do not share them.",
    effect: "reads",
    errors: [CommandFailed],
    input: access,
    output: hostsOutput({
      services: Schema.Array(
        Schema.Struct({
          service: Schema.String,
          log: Schema.String,
          truncated: Schema.Boolean.annotate({
            description: "True if `log` has more before it",
          }),
        }),
      ),
      more: Schema.Boolean.annotate({
        description: `True if more than ${String(MOST)} have failed`,
      }),
    }),
  },
) {}
