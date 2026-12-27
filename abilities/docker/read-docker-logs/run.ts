import { Effect } from "effect";
import { endOfLog } from "suco/hide";
import { makeAskHosts } from "suco/hosts";
import { shellFor } from "../_docker/index.ts";
import { ReadDockerLogs } from "./contract.ts";

export const ReadDockerLogsImplementation = ReadDockerLogs.implement(
  Effect.map(makeAskHosts, (ask) => ({ container, lines = 30, ...given }) => {
    const end = endOfLog({ lines, characters: 8000 });
    return ask({
      ...given,
      script: `${shellFor(container)}
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
trap 'exit 1' HUP INT TERM
{ docker container logs --tail ${String(end.ask.lines)} -- '${container}' 2>&1 || touch "$d/failed"; } |
  tail -c ${String(end.ask.bytes)} >"$d/log"
# The last line is why it failed. The others are from the log.
if [ -e "$d/failed" ]; then tail -n 1 "$d/log" >&2; exit 1; fi
cat "$d/log"
`,
      timeoutSeconds: 45,
      read: (stdout) => {
        const { log, truncated } = end.read(stdout);
        return Effect.succeed({ log: log.trimEnd(), truncated });
      },
    });
  }),
);
