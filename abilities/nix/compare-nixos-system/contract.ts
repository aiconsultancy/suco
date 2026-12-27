import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput, SshHosts } from "suco/hosts";
import { NeedsRestart, System, Unit } from "../_nix/index.ts";

/** An address with a user, a password or a parameter that can be a key is not allowed. */
const FLAKE =
  /^(?:\/|[a-z][a-z0-9+.-]*:)[^\s\p{Cc}'"\\@?&#]*(?:[?&](?:dir|host|ref|rev|shallow|submodules)=[^\s\p{Cc}'"\\@?&#]*)*(?:#[^\s\p{Cc}'"\\@?&#]+)?$/u;

export const Comparison = Schema.Struct({
  built: System,
  running: System,
  needsRestart: NeedsRestart,
  packages: Schema.Struct({
    name: Schema.String,
    from: Schema.String,
    to: Schema.String,
  })
    .pipe(Schema.Array)
    .annotate({
      description: "Other versions. `∅`: not there. `ε`: without a version",
    }),
  units: Schema.Record(
    Schema.Literals(["added", "changed", "removed"]),
    Schema.Array(Unit),
  ).annotate({
    description:
      "Of systemd, in `/etc/systemd/system`. In `a.target.wants`, other units start with it",
  }),
});

export class CompareNixosSystem extends Ability("compare-nixos-system", {
  description:
    "What would a new configuration change on a NixOS computer: which versions of packages, which units of systemd, and does it need a restart? Of this computer, or of several over SSH at the same time. It activates nothing, but it runs the code of the flake there, to evaluate and to build it, so use it only with a source that you trust. What it builds fills the Nix store until the next garbage collection.",
  effect: "writes",
  input: {
    hosts: SshHosts,
    flake: Schema.String.check(Schema.isMaxLength(500), Schema.isPattern(FLAKE))
      .annotate({
        description:
          "A path on that computer or an address without a user or a key, and the name in `nixosConfigurations` if it is not the name of the computer, such as /etc/nixos#web or github:me/config#web. Default: what is in /etc/nixos",
      })
      .pipe(Schema.optionalKey),
  },
  output: hostsOutput(Comparison.fields),
  errors: [CommandFailed],
}) {}
