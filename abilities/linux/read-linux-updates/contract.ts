import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput } from "suco/hosts";
import { access, Manager, RebootNeeded } from "../_linux/index.ts";

export const MOST = 100;
export const Updates = Schema.Struct({
  manager: Manager,
  rebootNeeded: RebootNeeded,
  indexAgeSeconds: Schema.NullOr(Schema.Int).annotate({
    description:
      "How old its list of packages is. Newer updates are not here. Null if it does not say it",
  }),
  updates: Schema.Struct({
    package: Schema.String,
    version: Schema.String,
    security: Schema.NullOr(Schema.Boolean).annotate({
      description: "Null if the package manager does not say it, as on Alpine",
    }),
  }).pipe(Schema.Array),
  more: Schema.Boolean.annotate({
    description: `True if there are more than ${String(MOST)} updates`,
  }),
});

export class ReadLinuxUpdates extends Ability("read-linux-updates", {
  description:
    "List pending Linux package updates and flag security updates when the package manager can identify them. Check whether this computer or each SSH host needs a reboot.",
  effect: "reads",
  errors: [CommandFailed],
  input: access,
  output: hostsOutput(Updates.fields),
}) {}
