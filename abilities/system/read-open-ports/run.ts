import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { OpenPort, ReadOpenPorts } from "./contract.ts";

/** On macOS, `lsof` ends with 1 if it finds nothing. The `lsof` of BusyBox knows no options. */
const SCRIPT = `LC_ALL=C; export LC_ALL
if [ "$(uname -s)" = Darwin ]; then
  found=$(lsof -nP -iTCP -sTCP:LISTEN)
  code=$?
  [ $code -le 1 ] || exit $code
  printf '%s\\n' "$found" | tail -n +2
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

/** A line in another form has no port, and then the whole answer is not correct. */
const read = (stdout: string) =>
  Effect.map(
    decode(
      stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const { port, address, program, pid } =
            (OF_SS.exec(line) ?? OF_LSOF.exec(line))?.groups ?? {};
          return {
            port: Number(port),
            address,
            ...(program === undefined ? {} : { program }),
            ...(pid === undefined ? {} : { pid: Number(pid) }),
          };
        }),
    ),
    (ports) => ({ ports: ports.toSorted((a, b) => a.port - b.port) }),
  );

export const ReadOpenPortsImplementation = ReadOpenPorts.implement(
  Effect.map(
    makeAskHosts,
    (ask) =>
      ({ hosts, sudo = false }) =>
        ask({ hosts, script: SCRIPT, sudo, timeoutSeconds: 30, read }),
  ),
);
