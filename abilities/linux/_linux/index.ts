import { Schema } from "effect";
import { ScriptOptions, SshHosts } from "suco/hosts";

export const access = { hosts: SshHosts, sudo: ScriptOptions.fields.sudo };

export const Unit = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.:@-]*\.service$/u),
  Schema.isMaxLength(255),
);

/** A command that fails stops a script, and what it printed says why. */
const SHELL = `set -eu
export LC_ALL=C DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
fail() { echo "$1" >&2; exit 1; }
`;

export const SYSTEMD = `${SHELL}
ctl() { systemctl --no-pager --no-ask-password "$@"; }
`;

export const PACKAGES = `${SHELL}
if command -v apt-get >/dev/null; then pm=apt
elif command -v dnf >/dev/null; then pm=dnf
elif command -v apk >/dev/null; then pm=apk
else fail 'This needs apt, dnf or apk'; fi

apt() { apt-get -q -y --no-remove -o DPkg::Lock::Timeout=60 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"; }
# Without this, DNF leaves out a repository that does not answer.
dnf() { command dnf -q -y --setopt='*.skip_if_unavailable=False' "$@"; }

# Prints nothing if the system does not say it.
reboot() {
  if [ -e /run/reboot-required ]; then echo yes
  elif [ $pm = dnf ] && dnf needs-restarting --help >/dev/null 2>&1; then
    code=0; dnf needs-restarting -r >/dev/null 2>&1 || code=$?
    case $code in 0) echo no;; 1) echo yes;; esac
  elif grep -qx ID=ubuntu /etc/os-release 2>/dev/null; then echo no; fi
}
# If not, nobody can say which updates of APT are for security.
has_security() { policy=$(apt-cache policy) || exit $?; printf '%s\\n' "$policy" | grep -q ' release .*[an]=[^,]*-security'; }
`;

export const Manager = Schema.Literals(["apt", "dnf", "apk"]);
export const RebootNeeded = Schema.NullOr(Schema.Boolean).annotate({
  description: "Null if the system does not say it",
});
export const rebootIn = (text: string) => (text === "" ? null : text === "yes");
