import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { SYSTEMD } from "../_linux/index.ts";
import { MOST, ReadLinuxFailedServices } from "./contract.ts";

const LINES = 20;
const LONGEST = 4000;

/** If it cannot read a log, `journalctl` says so in its place. */
const SCRIPT = `${SYSTEMD}
units=$(ctl list-units --failed --type=service --plain --no-legend --full)
units=$(printf '%s\\n' "$units" | head -n ${String(MOST + 1)})
log=$(mktemp)
trap 'rm -f "$log"' EXIT
trap 'exit 1' HUP INT TERM
while read -r unit _; do
  [ -n "$unit" ] || continue
  { journalctl --no-pager -b -o short-iso -n ${String(LINES + 1)} -u "$unit" || printf '\\njournalctl exit code %s\\n' "$?"; } 2>&1 |
    tail -c ${String(LONGEST + 1)} >"$log"
  bytes=$(wc -c <"$log")
  cut=end; [ "$bytes" -le ${String(LONGEST)} ] || cut=more
  text=$(tail -c ${String(LONGEST)} "$log")
  printf 'unit %s %s\\n' "$unit" "$cut"
  printf '%s\\n' "$text" | sed 's/^/ /'
done <<EOF
$units
EOF
`;

const decode = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.String, Schema.Literals(["end", "more"])]),
);
const read = Effect.fnUntraced(function* (stdout: string) {
  const [, ...units] = `\n${stdout}`.split("\nunit ");
  const services = [];
  for (const text of units.slice(0, MOST)) {
    const [header = "", ...lines] = text.trimEnd().split("\n");
    const [service, cut] = yield* decode(header.split(" "));
    const log = lines
      .slice(-LINES)
      .map((line) => line.slice(1))
      .join("\n");
    services.push({
      service,
      log,
      truncated: cut === "more" || lines.length > LINES,
    });
  }
  return { services, more: units.length > MOST };
});

export const ReadLinuxFailedServicesImplementation =
  ReadLinuxFailedServices.implement(
    Effect.map(
      makeAskHosts,
      (ask) => (given) =>
        ask({ ...given, script: SCRIPT, timeoutSeconds: 45, read }),
    ),
  );
