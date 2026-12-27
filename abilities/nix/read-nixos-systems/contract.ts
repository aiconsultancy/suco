import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput, SshHosts } from "suco/hosts";
import { NeedsRestart, System, Unit } from "../_nix/index.ts";

export const Systems = Schema.Struct({
  running: System,
  revision: Schema.NullOr(Schema.String).annotate({
    description:
      "The commit of the configuration that runs. Null if it does not say it",
  }),
  profile: System.annotate({
    description: "The boot loader can have another one for the next start",
  }),
  needsRestart: NeedsRestart,
  failedUnits: Schema.Array(Unit).annotate({
    description: "They failed, or systemd starts them again and again",
  }),
  generations: Schema.Struct({
    number: Schema.Int,
    time: Schema.String,
    ...System.fields,
  })
    .pipe(Schema.Array)
    .annotate({ description: "All that are left, the newest first" }),
});

export class ReadNixosSystems extends Ability("read-nixos-systems", {
  description:
    "Which system does a NixOS computer run, does it need a restart, which services failed, and which generations can it go back to? Of this computer, or of several over SSH at the same time.",
  effect: "reads",
  input: { hosts: SshHosts },
  output: hostsOutput(Systems.fields),
  errors: [CommandFailed],
}) {}
