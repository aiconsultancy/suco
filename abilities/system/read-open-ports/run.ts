import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { OpenPort, ReadOpenPorts } from "./contract.ts";

/** On macOS, `lsof` ends with 1 if it finds nothing. The `lsof` of BusyBox knows no options. */
const SCRIPT = `LC_ALL=C; export LC_ALL
if [ "$(uname -s)" = Darwin ]; then
  lsof -nP -iTCP -sTCP:LISTEN
  true
elif command -v ss >/dev/null; then
  ss -Hltnp
else
  echo "This needs the program ss, of the package iproute2" >&2
  exit 1
fi
`;
const OF_SS =
  /^LISTEN\s+\d+\s+\d+\s+(?<address>\S+):(?<port>\d+)\s+\S+(?:\s+users:\(\("(?<program>[^"]*)",pid=(?<pid>\d+))?/u;
const OF_LSOF =
  /^(?<program>\S+)\s+(?<pid>\d+)\s.*\sTCP\s+(?<address>\S+):(?<port>\d+)\s+\(LISTEN\)/u;

const decode = Schema.decodeUnknownEffect(Schema.Array(OpenPort));

const read = (stdout: string) =>
  decode(
    stdout.split("\n").flatMap((line) => {
      const found = (OF_SS.exec(line) ?? OF_LSOF.exec(line))?.groups;
      if (found === undefined) {
        return [];
      }
      const { program, pid } = found;
      return [
        {
          port: Number(found["port"]),
          address: found["address"],
          ...(program === undefined ? {} : { program }),
          ...(pid === undefined ? {} : { pid: Number(pid) }),
        },
      ];
    }),
  );

export const ReadOpenPortsImplementation = ReadOpenPorts.implement(
  Effect.gen(function* () {
    const ask = yield* makeAskHosts;

    return Effect.fn(function* ({ hosts, sudo = false }) {
      const { found, failed } = yield* ask({
        hosts,
        options: { script: SCRIPT, sudo, timeoutSeconds: 30 },
        read: (stdout) =>
          Effect.map(read(stdout), (ports) => ({
            ports: ports.toSorted((a, b) => a.port - b.port),
          })),
      });
      return { systems: found, failed };
    });
  }),
);
