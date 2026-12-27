import { Effect, Schema } from "effect";
import { Manager, PACKAGES, rebootIn, RebootNeeded } from "./index.ts";

const MOST = 100;
const Versions = Schema.Array(Schema.String);

export const Changes = Schema.Struct({
  manager: Manager,
  rebootNeeded: RebootNeeded,
  changed: Schema.Boolean,
  changes: Schema.Struct({
    package: Schema.String,
    before: Versions,
    after: Versions,
  }).pipe(Schema.Array),
  more: Schema.Boolean.annotate({
    description: `True if more than ${String(MOST)} packages changed`,
  }),
  problem: Schema.optionalKey(
    Schema.String.annotate({
      description: "What the package manager said if it did not do all",
    }),
  ),
});

/**
 * A script that changes packages, and says which are others then, also if that fails. `prepare` fails
 * if there is nothing to do it with, and calls `refresh` before a change.
 */
export const scriptFor = (prepare: string, change: string) => `${PACKAGES}
refresh() {
  [ "$(id -u)" = 0 ] || fail 'Only root can change packages. Set sudo, or log in as root'
  case $pm in
    apt) apt -o APT::Update::Error-Mode=any update;;
    dnf) dnf --refresh makecache;;
    apk) apk update;;
  esac >/dev/null
}
installed() {
  case $pm in
    apt) dpkg-query -W -f='\${db:Status-Status} \${Package}:\${Architecture} \${Version}\\n';;
    dnf) rpm -qa --qf 'installed %{NAME}.%{ARCH} %{EPOCHNUM}:%{VERSION}-%{RELEASE}\\n';;
    apk) list=$(apk list --installed --manifest) || return $?; printf '%s\\n' "$list" | sed 's/^/installed /';;
  esac
}
before=$(installed)
${prepare}
log=$(mktemp)
trap 'rm -f "$log"' EXIT
trap 'exit 1' HUP INT TERM
printf '%s\\n' "$before"
echo changed
code=0
(
${change}
) >"$log" 2>&1 || code=$?
installed
echo "ended $pm $(reboot)"
if [ "$code" != 0 ]; then
  problem=$(tail -c 2000 "$log")
  if printf '%s\\n' "$problem" | grep -q '[^[:space:]]'; then printf '%s\\n' "$problem"; else echo "Package manager exit code $code"; fi
fi
`;

const PARTS =
  /^(?<before>.*?)^changed\n(?<after>.*?)^ended (?<manager>\S+) (?<reboot>\S*)\n(?<problem>.*)$/msu;
const decode = Schema.decodeUnknownEffect(
  Schema.Struct({
    before: Schema.String,
    after: Schema.String,
    manager: Manager,
    reboot: Schema.String,
    problem: Schema.String,
  }),
);

/** A package can be there in more than one version, such as the kernel. */
const versionsIn = (text: string) => {
  const all = Array.from(
    text.matchAll(/^installed (\S+) (\S+)$/gmu),
    ([, name = "", version = ""]) => ({ name, version }),
  );
  return Map.groupBy(all, ({ name }) => name);
};

export const readChanges = Effect.fnUntraced(function* (stdout: string) {
  const parts = yield* decode(PARTS.exec(stdout)?.groups);
  const old = versionsIn(parts.before);
  const now = versionsIn(parts.after);
  const of = (all: typeof old, name: string) =>
    (all.get(name) ?? []).map(({ version }) => version).toSorted();
  const changes = [...new Set([...old.keys(), ...now.keys()])]
    .toSorted()
    .map((name) => ({
      package: name,
      before: of(old, name),
      after: of(now, name),
    }))
    .filter(({ before, after }) => before.join(" ") !== after.join(" "));
  const problem = parts.problem.trim();
  return {
    manager: parts.manager,
    rebootNeeded: rebootIn(parts.reboot),
    changed: changes.length > 0,
    changes: changes.slice(0, MOST),
    more: changes.length > MOST,
    ...(problem === "" ? {} : { problem }),
  };
});
