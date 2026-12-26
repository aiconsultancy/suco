import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { FindProcesses, Process } from "./contract.ts";

const LIMIT = 10;
/** `comm` and `args` can have spaces, so each comes last in a list of its own. */
const scriptFor = (withArguments: boolean) => `LC_ALL=C; export LC_ALL
# Without a width, Linux cuts the name of a user.
user=user
[ "$(uname -s)" = Darwin ] || user=user:32
if ! ps -A -o pcpu= -o $user= >/dev/null 2>&1; then
  echo "This needs the program ps, of the package procps" >&2
  exit 1
fi
ps -A -o pid= -o ppid= -o $user= -o pcpu= -o rss= -o comm= || exit
${withArguments ? "echo arguments\nps -A -o pid= -o args=" : ""}
`;
const PROCESS =
  /^\s*(?<pid>\d+)\s+(?<parent>\d+)\s+(?<user>\S+)\s+(?<cpu>[\d.]+)\s+(?<memory>\d+)\s+(?<program>.+?)\s*$/u;
const ARGUMENTS = /^\s*(?<pid>\d+)\s+(?<text>.*?)\s*$/u;

const decode = Schema.decodeUnknownEffect(Schema.Array(Process));

const read = (stdout: string) => {
  const [processes = "", args = ""] = stdout.split(/^arguments\n/mu);
  const argumentsOf = new Map(
    args.split("\n").map((line) => {
      const { pid = "", text = "" } = ARGUMENTS.exec(line)?.groups ?? {};
      return [pid, text] as const;
    }),
  );
  return decode(
    processes.split("\n").flatMap((line) => {
      const found = PROCESS.exec(line)?.groups;
      if (found === undefined) {
        return [];
      }
      const { pid = "", program = "" } = found;
      const text = argumentsOf.get(pid);
      return [
        {
          pid: Number(pid),
          parent: Number(found["parent"]),
          user: found["user"],
          cpuPercent: Number(found["cpu"]),
          memoryBytes: Number(found["memory"]) * 1024,
          // macOS gives the whole path.
          program: program.replace(/^\/.*\//u, ""),
          ...(text === undefined ? {} : { arguments: text }),
        },
      ];
    }),
  );
};

export const FindProcessesImplementation = FindProcesses.implement(
  Effect.gen(function* () {
    const ask = yield* makeAskHosts;

    return Effect.fn(function* (input) {
      const { hosts, program = "", user, order = "cpu", limit = LIMIT } = input;
      const words = program.toLowerCase();
      const { found, failed } = yield* ask({
        hosts,
        options: {
          script: scriptFor(input.arguments === true),
          timeoutSeconds: 30,
        },
        read: (stdout) =>
          Effect.map(read(stdout), (all) => {
            const fitting = all
              .filter(
                (one) =>
                  one.program.toLowerCase().includes(words) &&
                  (user === undefined || one.user === user),
              )
              .toSorted((a, b) =>
                order === "cpu"
                  ? b.cpuPercent - a.cpuPercent
                  : b.memoryBytes - a.memoryBytes,
              );
            return {
              processes: fitting.slice(0, limit),
              found: fitting.length,
            };
          }),
      });
      return { systems: found, failed };
    });
  }),
);
