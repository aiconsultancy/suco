import { Effect } from "effect";
import { makeAskHosts } from "suco/hosts";
import { SYSTEMD } from "../_linux/index.ts";
import { MOST, ReadLinuxFailedServices } from "./contract.ts";

const LINES = 20;
const LONGEST = 4000;

/** If it cannot read a log, `journalctl` says so in its place. A character has at most 4 bytes. */
const SCRIPT = `${SYSTEMD}
units=$(ctl list-units --failed --type=service --plain --no-legend --full)
printf '%s\\n' "$units" | head -n ${String(MOST + 1)} | while read -r unit _; do
  [ -n "$unit" ] || continue
  echo "unit $unit"
  { journalctl --no-pager -b -o short-iso -n ${String(LINES + 1)} -u "$unit" || echo "It ended with the code $?"; } 2>&1 |
    tail -c ${String(4 * LONGEST)} | sed 's/^/ /'
done
`;

const read = (stdout: string) => {
  const [, ...units] = `\n${stdout}`.split("\nunit ");
  return Effect.succeed({
    services: units.slice(0, MOST).map((text) => {
      const [service = "", ...lines] = text.trimEnd().split("\n");
      const end = lines
        .slice(-LINES)
        .map((line) => line.slice(1))
        .join("\n");
      return {
        service,
        log: end.slice(-LONGEST),
        truncated: lines.length > LINES || end.length > LONGEST,
      };
    }),
    more: units.length > MOST,
  });
};

export const ReadLinuxFailedServicesImplementation =
  ReadLinuxFailedServices.implement(
    Effect.map(
      makeAskHosts,
      (ask) => (given) =>
        ask({ ...given, script: SCRIPT, timeoutSeconds: 45, read }),
    ),
  );
