import { Effect, Schema } from "effect";
import { makeExecute } from "suco/commands";
import { reasonIn } from "../_nix/index.ts";
import { FindNixPackages, FoundPackages, NixFailed } from "./contract.ts";
import { searchFor } from "./search.ts";

const decode = Schema.decodeEffect(Schema.fromJsonString(FoundPackages));

export const FindNixPackagesImplementation = FindNixPackages.implement(
  Effect.map(makeExecute, (execute) =>
    Effect.fn(
      function* ({ words, set, nixpkgs }) {
        const { exitCode, stdout, stderr } = yield* execute("nix", [
          "eval",
          // Only for this call: the configuration of the user stays as it is, and Nix builds nothing.
          "--extra-experimental-features",
          "nix-command flakes",
          "--no-accept-flake-config",
          "--no-allow-import-from-derivation",
          "--no-write-lock-file",
          "--json",
          // Nix runs this code, so it is no input. A commit can be of a fork, which GitHub has there too.
          `${nixpkgs ? `github:NixOS/nixpkgs/${nixpkgs}` : "nixpkgs"}#pkgs`,
          "--apply",
          searchFor(words, set),
        ]);
        if (exitCode !== 0) {
          return yield* NixFailed.make({ reason: reasonIn(stderr) });
        }
        const found = yield* decode(stdout);
        return set !== undefined && found.packages.length === 0
          ? yield* NixFailed.make({
              reason: `No name in ${set} has all these words, and it did not read the descriptions there. Try one word, or another one`,
            })
          : found;
      },
      Effect.timeout("5 minutes"),
      Effect.catchTag(["SchemaError", "TimeoutError"], ({ message }) =>
        NixFailed.make({ reason: message }),
      ),
      Effect.catchTag("CommandFailed", ({ reason }) =>
        NixFailed.make({
          // The rest of the reason is the whole function in the Nix language.
          reason: `nix is not here, or something stopped it (${reason.split(" (", 1).join("")}). Get it at https://nixos.org/download`,
        }),
      ),
    ),
  ),
);
