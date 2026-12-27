import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { PACKAGES, rebootIn } from "../_linux/index.ts";
import { MOST, ReadLinuxUpdates, Updates } from "./contract.ts";

const SCRIPT = `${PACKAGES}
updates() {
  case $pm in
    apt) command apt list --upgradable;;
    # It ends with 100 if there are some.
    dnf) list=$(dnf check-update "$@") || { code=$?; [ "$code" = 100 ] || exit "$code"; }; echo "$list" | sed '/^Obsolet/,$d';;
    apk) apk --no-network version -l '<';;
  esac
}
case $pm in
  # Its files have the time of the repository, so ask when they came here.
  apt) times=$(stat -c %Z /var/lib/apt/lists/*Release 2>/dev/null || :);;
  dnf)
    dnf makecache >/dev/null
    times=$(stat -c %Y /var/cache/libdnf5/*/repodata/repomd.xml /var/cache/dnf/*/repodata/repomd.xml 2>/dev/null || :);;
  apk) times=$(stat -c %Y /etc/apk/cache/APKINDEX.* /var/cache/apk/APKINDEX.* 2>/dev/null || :);;
esac
[ -n "$times" ] || [ $pm = dnf ] || fail "There is no list of packages yet. Run $pm update first"
echo "$pm $(reboot)"
date +%s
echo "$times"
echo updates
updates
echo security
case $pm in
  apt) if has_security; then echo known; fi;;
  dnf) updates --security;;
esac
`;

const PARTS =
  /^(?<manager>\S+) (?<reboot>\S*)\n(?<now>\d+)\n(?<times>.*?)^updates\n(?<updates>.*?)^security\n(?<security>.*)$/msu;
/** The first line of APT, DNF 5 and APK says only what comes. */
const TITLE = /^(?:Listing\.\.\.|Upgrades$|Installed:)/u;
const PATTERNS = {
  /** Such as `openssl/stable-security 3.1 amd64 [upgradable from: 3.0]`. */
  apt: /^(?<name>[^/]+)\/(?<from>\S+) (?<version>\S+) /u,
  /** Such as `openssl.x86_64  1:3.1-1.fc43  updates`. */
  dnf: /^(?<name>\S+)\s+(?<version>\S+)\s+\S+$/u,
  /** Such as `busybox-extras-1.37.0-r0 < 1.37.0-r2`. */
  apk: /^(?<name>\S+)-\d[^\s-]*-r\d+\s+<\s+(?<version>\S+)/u,
};
const text = Schema.String;
const decodeParts = Schema.decodeUnknownEffect(
  Schema.Struct({
    manager: Updates.fields.manager,
    reboot: text,
    now: text,
    times: text,
    updates: text,
    security: text,
  }),
);
const decode = Schema.decodeUnknownEffect(Updates);
const linesIn = (all: string) =>
  all.split("\n").filter((line) => line.trim() !== "" && !TITLE.test(line));

const read = Effect.fnUntraced(function* (stdout: string) {
  const parts = yield* decodeParts(PARTS.exec(stdout)?.groups);
  const { manager } = parts;
  const rowsIn = (all: string) =>
    linesIn(all).map((line) => PATTERNS[manager].exec(line)?.groups ?? {});
  const times = linesIn(parts.times).map(Number);
  const rows = rowsIn(parts.updates);
  const forSecurity = new Set(rowsIn(parts.security).map((row) => row["name"]));
  const isForSecurity = {
    apt: ({ from = "" }: Record<string, string>) =>
      parts.security === "" ? null : from.includes("-security"),
    dnf: ({ name }: Record<string, string>) => forSecurity.has(name),
    apk: () => null,
  }[manager];
  return yield* decode({
    manager,
    rebootNeeded: rebootIn(parts.reboot),
    indexAgeSeconds:
      times.length === 0
        ? null
        : Math.max(0, Number(parts.now) - Math.min(...times)),
    updates: rows.slice(0, MOST).map((row) => ({
      package: row["name"],
      version: row["version"],
      security: isForSecurity(row),
    })),
    more: rows.length > MOST,
  });
});

export const ReadLinuxUpdatesImplementation = ReadLinuxUpdates.implement(
  Effect.map(
    makeAskHosts,
    (ask) => (given) =>
      ask({ ...given, script: SCRIPT, timeoutSeconds: 120, read }),
  ),
);
