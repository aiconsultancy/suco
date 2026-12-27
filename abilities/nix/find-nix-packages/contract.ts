import { Schema } from "effect";
import { Ability } from "suco";

export class NixFailed extends Schema.TaggedError<NixFailed>()("NixFailed", {
  reason: Schema.String,
}) {}

export const FoundPackages = Schema.Struct({
  nixpkgs: Schema.String.annotate({ description: "Its version and commit" }),
  packages: Schema.Struct({
    attribute: Schema.String.annotate({
      description: "What to write after `pkgs.` or `nixpkgs#`",
    }),
    version: Schema.NullOr(Schema.String),
    description: Schema.NullOr(Schema.String),
    program: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
    refused: Schema.String.pipe(Schema.Array, Schema.NullOr).annotate({
      description: "Why Nix refuses it without a setting, such as `unfree`",
    }),
  })
    .pipe(Schema.Array)
    .annotate({
      description:
        "Null is what Nix could not evaluate, and an empty text is what a package does not have. A package can be missing here if the words are only in its description, or if Nix cannot evaluate it",
    }),
  more: Schema.Boolean.annotate({ description: "If so, give more words" }),
});

export class FindNixPackages extends Ability("find-nix-packages", {
  description:
    "Find packages in nixpkgs by words, with their version and the exact attribute to use in a Nix configuration or command. It looks at the names of all main packages, or of one set such as python3Packages, and at descriptions only where it has them: of most main packages, and of none in a set. It needs `nix`, but much less time and memory than `nix search`.",
  effect: "reads",
  input: {
    words: Schema.Array(
      Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._+-]{1,50}$/u)),
    )
      .check(Schema.isMinLength(1), Schema.isMaxLength(10))
      .annotate({ description: "A package fits if it has all of them" }),
    set: Schema.String.check(
      Schema.isMaxLength(100),
      Schema.isPattern(/^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/u),
    )
      .annotate({ description: "Look only in this set, and not in the main" })
      .pipe(Schema.optionalKey),
    nixpkgs: Schema.String.check(
      Schema.isPattern(
        /^(?:master|(?:nixos|nixpkgs|release)-[a-z0-9.-]{1,50})$/u,
      ),
    )
      .annotate({
        description:
          "A branch of NixOS/nixpkgs, such as nixos-26.11. Default: the nixpkgs that the command `nix` uses",
      })
      .pipe(Schema.optionalKey),
  },
  output: FoundPackages.fields,
  errors: [NixFailed],
}) {}
