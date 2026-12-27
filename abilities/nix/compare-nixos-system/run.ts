import { stripVTControlCharacters } from "node:util";
import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import {
  linesIn,
  reasonIn,
  restartIn,
  SHELL,
  systemIn,
} from "../_nix/index.ts";
import { Comparison, CompareNixosSystem } from "./contract.ts";

/** `nixos-rebuild build` leaves a link with the name `result` in the current folder. */
const scriptFor = (flake: string | undefined) => `${SHELL}
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
trap 'exit 129' HUP INT TERM
cd "$folder"
nixos-rebuild build --no-write-lock-file --option accept-flake-config false ${flake === undefined ? "" : `--flake '${flake}'`} >&2
describe running /run/current-system
old=$path/etc/systemd/system
describe built result
new=$path/etc/systemd/system
needs_restart result
nix --extra-experimental-features 'nix-command flakes' store diff-closures /run/current-system ./result >packages
sed 's/^/package /' packages
# An alias can lead to another unit with the same text, and a link to a unit that is gone.
there() { [ -e "$1" ] || [ -L "$1" ]; }
leads_to() {
  target=$(readlink -m "$1")
  echo "\${target##*/}"
  [ -e "$1" ] || echo gone
  # The link of an alias stays in the folder.
  if [ -L "$1" ]; then
    link=$(readlink "$1")
    case $link in /*) ;; *) link=\${1%/*}/$link ;; esac
    folder_of_link=$(readlink -m "\${link%/*}")
    folder_of_unit=$(readlink -m "\${1%/*}")
    if [ "$folder_of_link" = "$folder_of_unit" ]; then echo alias; fi
  fi
}
units=$(ls "$old" && ls "$new")
units=$(echo "$units" | sort -u)
echo "$units" | while read -r unit; do
  if ! there "$old/$unit"; then echo "added $unit"; continue; fi
  if ! there "$new/$unit"; then echo "removed $unit"; continue; fi
  # A command that fails stops the script here. It would not in a condition.
  from=$(leads_to "$old/$unit")
  to=$(leads_to "$new/$unit")
  if [ "$from" != "$to" ]; then
    echo "changed $unit"
  elif [ -e "$new/$unit" ]; then
    # Such a folder has a link to each unit, and these are in the list too.
    case $unit in *.wants | *.requires | *.upholds) links=--no-dereference ;; *) links= ;; esac
    if diff -rq $links "$old/$unit" "$new/$unit" >/dev/null; then :
    elif [ $? = 1 ]; then echo "changed $unit"
    else exit 1; fi
  fi
done
`;

/** Such as `jq: 1.8.1 → 1.8.2, 25.8 KiB`. */
const PACKAGE =
  /^(?<name>\S+): (?<from>.+?) → (?<to>.+?)(?:, [+-]?[\d.]+ \w+)?$/u;
const ONLY_SIZE = /^\S+: [+-]?[\d.]+ \w+$/u;

const read = (stdout: string) =>
  Schema.decodeUnknownEffect(Comparison)({
    built: systemIn(stdout, "built"),
    running: systemIn(stdout, "running"),
    needsRestart: restartIn(stdout),
    packages: linesIn(stripVTControlCharacters(stdout), "package")
      .filter((line) => !ONLY_SIZE.test(line))
      .map((line) => PACKAGE.exec(line)?.groups),
    units: {
      added: linesIn(stdout, "added"),
      changed: linesIn(stdout, "changed"),
      removed: linesIn(stdout, "removed"),
    },
  });

export const CompareNixosSystemImplementation = CompareNixosSystem.implement(
  Effect.map(
    makeAskHosts,
    (ask) =>
      ({ hosts, flake }) =>
        Effect.map(
          ask({ hosts, script: scriptFor(flake), timeoutSeconds: 7200, read }),
          (answer) => ({
            ...answer,
            failed: answer.failed.map((one) => ({
              ...one,
              reason: reasonIn(one.reason),
            })),
          }),
        ),
  ),
);
