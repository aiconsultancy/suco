import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput } from "suco/hosts";
import { Changes } from "../_linux/change.ts";
import { access } from "../_linux/index.ts";

/** At the end of a name, a "-" tells `apt-get` to remove the package. */
const Package = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9._+-]*[A-Za-z0-9+])?$/u),
  Schema.isMaxLength(128),
);

export class EnsureLinuxPackages extends Ability("ensure-linux-packages", {
  description:
    "Install Linux packages by their exact names, if they are not there. It leaves those alone that are there, and installs nothing if one of the names does not exist.",
  effect: "writes",
  errors: [CommandFailed],
  input: {
    ...access,
    packages: Schema.Array(Package).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(20),
    ),
  },
  output: hostsOutput(Changes.fields),
}) {}
