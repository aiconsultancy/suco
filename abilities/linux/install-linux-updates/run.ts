import { Effect } from "effect";
import { makeAskHosts } from "suco/hosts";
import { readChanges, scriptFor } from "../_linux/change.ts";
import { InstallLinuxUpdates } from "./contract.ts";

const SCRIPTS = {
  all: scriptFor(
    "refresh",
    `case $pm in
  apt) apt --with-new-pkgs upgrade;;
  dnf) dnf upgrade;;
  apk) apk upgrade;;
esac`,
  ),
  security: scriptFor(
    `[ $pm != apk ] || fail 'Alpine does not say which updates are for security'
refresh
if [ $pm = apt ]; then
  has_security || fail 'APT has no repository for security updates here'
  # It leaves out those that are on hold. With one of these, APT would install none.
  plan=$(apt -s --with-new-pkgs upgrade)
  names=$(echo "$plan" | sed -n 's|^Inst \\([^ ]*\\) .*/[^ ,]*-security.*|\\1|p')
fi`,
    `case $pm in
  apt) [ -z "$names" ] || apt --only-upgrade install $names;;
  dnf) dnf upgrade --security;;
esac`,
  ),
};

export const InstallLinuxUpdatesImplementation = InstallLinuxUpdates.implement(
  Effect.map(
    makeAskHosts,
    (ask) =>
      ({ mode, ...given }) =>
        ask({
          ...given,
          script: SCRIPTS[mode],
          timeoutSeconds: 1800,
          read: readChanges,
        }),
  ),
);
