import { Effect } from "effect";
import { endOfLog } from "suco/hide";
import { makeAskHosts } from "suco/hosts";
import { SYSTEMD } from "../_linux/index.ts";
import { MOST, ReadLinuxFailedServices } from "./contract.ts";

const END = endOfLog({ lines: 20, characters: 4000 });

/** If it cannot read a log, `journalctl` says so in its place. */
const SCRIPT = `${SYSTEMD}
units=$(ctl list-units --failed --type=service --plain --no-legend --full)
printf '%s\\n' "$units" | head -n ${String(MOST + 1)} | while read -r unit _; do
  [ -n "$unit" ] || continue
  echo "unit $unit"
  { journalctl --no-pager -b -o short-iso -n ${String(END.ask.lines)} -u "$unit" || echo "It ended with the code $?"; } 2>&1 |
    tail -c ${String(END.ask.bytes)} | sed 's/^/ /'
done
`;

const read = (stdout: string) => {
  const [, ...units] = `\n${stdout}`.split("\nunit ");
  return Effect.succeed({
    services: units.slice(0, MOST).map((text) => {
      const [service = "", ...lines] = text.split("\n");
      const all = lines.map((line) => line.slice(1)).join("\n");
      const { log, truncated } = END.read(all);
      return { service, log: log.trimEnd(), truncated };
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
