import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { Host, PingHost, PingUnavailable } from "suco/hosts";
import { CheckEnv, EnvUnreadable } from "../check-env/contract.ts";
import { ListChanges } from "../list-changes/contract.ts";

export class CheckDeploy extends Ability("check-deploy", {
  description:
    "Say if this project is ready to deploy: it has all settings and something new, and the server answers.",
  effect: "reads",
  input: { server: Host },
  output: {
    ready: Schema.Boolean,
    problems: Schema.Array(Schema.String),
    changes: Schema.Array(Schema.String),
  },
  errors: [EnvUnreadable, CommandFailed, PingUnavailable],
  uses: [CheckEnv, ListChanges, PingHost],
}) {}
