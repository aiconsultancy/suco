import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { shellFor } from "../_docker/index.ts";
import { ReadDockerLogs } from "./contract.ts";

const LONGEST = 8000;
const Flag = Schema.decodeUnknownEffect(Schema.Literals(["more", "end"]));

export const ReadDockerLogsImplementation = ReadDockerLogs.implement(
  Effect.map(
    makeAskHosts,
    (ask) =>
      ({ container, lines = 30, ...given }) =>
        ask({
          ...given,
          script: `${shellFor(container)}
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
trap 'exit 1' HUP INT TERM
{ docker container logs --tail ${String(lines + 1)} -- '${container}' 2>&1 || touch "$d/failed"; } |
  tail -c ${String(LONGEST + 1)} >"$d/log"
if [ -e "$d/failed" ]; then cat "$d/log" >&2; exit 1; fi
if [ "$(wc -c <"$d/log")" -gt ${String(LONGEST)} ]; then echo more; else echo end; fi
tail -c ${String(LONGEST)} "$d/log"
`,
          timeoutSeconds: 45,
          read: (stdout) => {
            const [flag, ...rest] = stdout.trimEnd().split("\n");
            return Effect.map(Flag(flag), (flag) => ({
              log: rest.slice(-lines).join("\n"),
              truncated: flag === "more" || rest.length > lines,
            }));
          },
        }),
  ),
);
