import { Effect } from "effect";
import { makeAskHosts } from "suco/hosts";
import { readChanges, scriptFor } from "../_linux/change.ts";
import { EnsureLinuxPackages } from "./contract.ts";

/** Each manager also takes other things than the exact name of a package, so look for that first. */
const PREPARE = `has() {
  case $pm in
    apt) dpkg-query -W -f='\${db:Status-Status}\\n' -- "$1" 2>/dev/null | grep -qx installed;;
    dnf) rpm -q --qf '%{NAME}\\n' -- "$1" | grep -Fqx -- "$1";;
    apk) apk info -e -- "$1" >/dev/null;;
  esac
}
offered() {
  case $pm in
    # It also knows names that nobody can install. They have no candidate.
    apt) apt-cache policy -- "$1" | sed -n '/^[^ ]/{s/:$//;h;}; /^  Candidate: [0-9]/{g;p;}';;
    dnf) dnf repoquery --available --qf '%{name}\\n' -- "$1";;
    apk) apk search -x -q -- "$1";;
  esac | grep -Fx -- "$1" >/dev/null
}
missing=
for name in $names; do has "$name" || missing="$missing $name"; done
[ -z "$missing" ] || refresh
for name in $missing; do offered "$name" || fail "There is no package to install with exactly the name $name"; done
`;
const INSTALL = `[ -z "$missing" ] || case $pm in
  apt) apt install $missing;;
  dnf) dnf install $missing;;
  apk) apk add $missing;;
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
