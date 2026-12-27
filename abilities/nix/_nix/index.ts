import { stripVTControlCharacters } from "node:util";
import { Schema } from "effect";

export const System = Schema.Struct({
  path: Schema.String.check(
    Schema.isPattern(/^\/nix\/store\/[a-z0-9]{32}-[\w.+?=-]+$/u),
  ),
  version: Schema.NonEmptyString.annotate({ description: "Of NixOS" }),
});

/** A unit of systemd, such as `shop.service`. */
export const Unit = Schema.String.check(Schema.isPattern(/^\S+\.[a-z]+$/u));

export const NeedsRestart = Schema.NullOr(Schema.Boolean).annotate({
  description:
    "True if the kernel, its modules, its parameters or the initrd are not those of the last start. It does not see parameters that somebody changed in the boot menu. Null if one of them is not there",
});

/**
 * What each script for NixOS starts with. A command that fails stops it, and what it printed says why.
 * Only a restart changes the `boot_parts`. A link to a file that is gone has none of them, and neither
 * do some containers.
 */
export const SHELL = `set -eu
if [ ! -e /run/current-system/nixos-version ]; then
  echo "This computer does not run NixOS" >&2
  exit 1
fi
describe() { path=$(readlink -ev "$2"); version=$(cat "$2/nixos-version"); echo "$1 $path $version"; }
boot_parts() { readlink -e "$1/initrd" "$1/kernel" "$1/kernel-modules" && cat "$1/kernel-params"; }
needs_restart() {
  if now=$(boot_parts /run/booted-system) && next=$(boot_parts "$1"); then
    if [ "$now" = "$next" ]; then echo "needsRestart false"; else echo "needsRestart true"; fi
  else echo "needsRestart null"; fi 2>/dev/null
}
`;

/** The rest of each line that starts with `name`. */
export const linesIn = (stdout: string, name: string) =>
  stdout
    .split("\n")
    .filter((line) => line.startsWith(`${name} `))
    .map((line) => line.slice(name.length).trim());

/** What `describe` printed. */
export const systemIn = (stdout: string, name: string) => {
  const [path, ...version] = linesIn(stdout, name).join("").split(" ");
  return { path, version: version.join(" ") };
};

/** What `needs_restart` printed. Another text gives nothing, which no Schema accepts. */
export const restartIn = (stdout: string) => {
  const text = linesIn(stdout, "needsRestart").join("");
  return [true, false, null].find((value) => String(value) === text);
};

/** Each build that needs one that failed says so. After many of these, the reason is far away. */
const BECAUSE_OF_ANOTHER =
  /^error: (?:Cannot build .*\n\s+Reason: )?\d+ dependenc.*(?:\n[ \t].*)*\n?/gmu;

/** The end of the errors that Nix printed, or of all that it printed if there is no error. */
export const reasonIn = (stderr: string) => {
  const text = stripVTControlCharacters(stderr);
  const errors = text.slice(Math.max(0, text.search(/^error:/mu)));
  return errors.replace(BECAUSE_OF_ANOTHER, "").trim().slice(-2000);
};
