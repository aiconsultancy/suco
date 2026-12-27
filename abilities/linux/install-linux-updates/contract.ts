import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput } from "suco/hosts";
import { Changes } from "../_linux/change.ts";
import { access } from "../_linux/index.ts";

export class InstallLinuxUpdates extends Ability("install-linux-updates", {
  description:
    "Refresh package indexes and install Linux updates without questions. Choose all available updates or only security updates on a supported host. Reports package changes and whether a reboot is needed, but does not reboot.",
  effect: "destroys",
  errors: [CommandFailed],
  input: { ...access, mode: Schema.Literals(["all", "security"]) },
  output: hostsOutput(Changes.fields),
}) {}
