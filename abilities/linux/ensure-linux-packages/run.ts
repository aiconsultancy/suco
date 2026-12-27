import { Effect } from "effect";
import { makeAskHosts } from "suco/hosts";
import { readChanges, scriptFor } from "../_linux/change.ts";
import { EnsureLinuxPackages } from "./contract.ts";

/** Each manager also takes other things than the exact name of a package, so look for that first. */
const PREPARE = `present=$(printf '%s\\n' "$before" | awk -v pm="$pm" '$1=="installed" {if (pm=="apt") sub(/:[^:]+$/,"",$2); if (pm=="dnf") sub(/\\.[^.]+$/,"",$2); print $2}')
target_for() {
  case $pm in
    apt)
      policy=$(apt-cache policy -- "$1") || exit $?
      printf '%s\\n' "$policy" | awk -v pkg="$1" 'NR==1 && $0!=pkg ":" {exit} $1=="Candidate:" && $2 ~ /^[0-9][A-Za-z0-9.:+~_-]*$/ {print pkg "=" $2; exit}'
      return;;
    dnf) available=$(dnf repoquery --available --qf '%{name}\\n' -- "$1") || exit $?;;
    apk) available=$(apk search -x -q -- "$1") || exit $?;;
  esac
  printf '%s\\n' "$available" | grep -Fxq -- "$1" && printf '%s\\n' "$1"
}
missing=
for name in $names; do printf '%s\\n' "$present" | grep -Fxq -- "$name" || missing="$missing $name"; done
[ -z "$missing" ] || refresh
targets=
for name in $missing; do
  target=$(target_for "$name") || fail "Cannot check for an installable package with exactly the name $name"
  [ -n "$target" ] || fail "There is no installable package with exactly the name $name"
  targets="$targets $target"
done
`;
const INSTALL = `[ -z "$targets" ] || case $pm in
  apt) apt install $targets;;
  dnf) dnf install $targets;;
  apk) apk add $targets;;
esac`;

export const EnsureLinuxPackagesImplementation = EnsureLinuxPackages.implement(
  Effect.map(
    makeAskHosts,
    (ask) =>
      ({ packages, ...given }) =>
        ask({
          ...given,
          script: scriptFor(
            `names='${packages.join(" ")}'\n${PREPARE}`,
            INSTALL,
          ),
          timeoutSeconds: 1800,
          read: readChanges,
        }),
  ),
);
