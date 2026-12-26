import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { ReadSystemUsage, Usage } from "./contract.ts";

/**
 * Each line has a name and its values. `df` comes last. It has a line for each disk, and the
 * type of the file system only on Linux.
 */
const SCRIPT = `LC_ALL=C; export LC_ALL
echo "hostname $(uname -n)"
echo "kernel $(uname -r)"
echo "machine $(uname -m)"
echo "cpus $(getconf _NPROCESSORS_ONLN)"
if [ "$(uname -s)" = Darwin ]; then
  echo "os macOS $(sw_vers -productVersion)"
  start=$(sysctl -n kern.boottime | sed 's/^{ sec = \\([0-9]*\\).*/\\1/')
  echo "uptime $(($(date +%s) - start))"
  echo "load $(sysctl -n vm.loadavg | tr -d '{}')"
  echo "memoryTotal $(sysctl -n hw.memsize)"
  vm_stat | awk '
    /page size of/ { size = $8 }
    /^Pages (free|inactive|speculative):/ { pages += $NF }
    END { printf "memoryAvailable %.0f\\n", pages * size }'
  sysctl -n vm.swapusage | awk '
    function bytes(text) {
      return text * (text ~ /G$/ ? 1073741824 : text ~ /K$/ ? 1024 : 1048576)
    }
    { printf "swapTotal %.0f\\nswapUsed %.0f\\n", bytes($3), bytes($6) }'
  echo disks
  df -kP
else
  echo "os $([ -r /etc/os-release ] && . /etc/os-release; echo "\${PRETTY_NAME:-Linux}")"
  awk '{ printf "uptime %d\\n", $1 }' /proc/uptime
  awk '{ print "load", $1, $2, $3 }' /proc/loadavg
  awk '
    { bytes[$1] = $2 * 1024 }
    END {
      printf "memoryTotal %.0f\\n", bytes["MemTotal:"]
      # Some containers do not have it.
      available = bytes["MemAvailable:"]
      if (!available) available = bytes["MemFree:"] + bytes["Buffers:"] + bytes["Cached:"]
      printf "memoryAvailable %.0f\\n", available
      printf "swapTotal %.0f\\n", bytes["SwapTotal:"]
      printf "swapUsed %.0f\\n", bytes["SwapTotal:"] - bytes["SwapFree:"]
    }' /proc/meminfo
  echo disks
  # A share whose server is off stops df, and with it all that this script found.
  timeout 10 df -kPT
  case $? in
  124 | 143) echo "shares missing"; df -kPTl ;;
  127) df -kPT ;;
  esac
fi
# df fails if it cannot read one of many, such as a share of another user.
true
`;

/** They are in memory, or show the files of another one. */
const NOT_REAL =
  /^(?:tmpfs|devtmpfs|devfs|ramfs|efivarfs|squashfs|overlay|autofs|fuse\.(?:portal|snapfuse|lxcfs)|map .*)$/u;
/** Parts of the one disk of a Mac that only the system uses. */
const OF_MACOS = /^\/System\/Volumes\/(?!Data$)/u;
/** Docker takes these files from the disk of its host. */
const OF_CONTAINER = /^\/etc\/(?:hosts|hostname|resolv\.conf)$/u;
const TYPED =
  /^(?<source>\S.*?)\s+(?<kind>\S+)\s+(?<total>\d+)\s+(?<used>\d+)\s+(?<available>\d+)\s+(?<percent>\d+)%\s+(?<mount>\/.*)$/u;
const UNTYPED =
  /^(?<source>\S.*?)\s+(?<total>\d+)\s+(?<used>\d+)\s+(?<available>\d+)\s+(?<percent>\d+)%\s+(?<mount>\/.*)$/u;

const disksIn = (text: string) => {
  const pattern = /^Filesystem\s+Type\s/mu.test(text) ? TYPED : UNTYPED;
  const disks = text.split("\n").flatMap((line) => {
    const found = pattern.exec(line)?.groups;
    if (found === undefined) {
      return [];
    }
    const { source = "", kind, mount = "" } = found;
    const isReal =
      !NOT_REAL.test(kind ?? source) &&
      !OF_MACOS.test(mount) &&
      !OF_CONTAINER.test(mount);
    // In a container of Docker, `/` is an overlay.
    return isReal || mount === "/"
      ? [
          {
            mount,
            source,
            ...(kind === undefined ? {} : { kind }),
            totalBytes: Number(found["total"]) * 1024,
            usedBytes: Number(found["used"]) * 1024,
            availableBytes: Number(found["available"]) * 1024,
            usedPercent: Number(found["percent"]),
          },
        ]
      : [];
  });
  // One disk can be in more than one place, as with Btrfs.
  return disks.filter(
    ({ source }, index) =>
      disks.findIndex((one) => one.source === source) === index,
  );
};

const decode = Schema.decodeUnknownEffect(Usage);

/** Get the usage from what the script printed. */
export const readUsage = (stdout: string) => {
  const [facts = "", disks = ""] = stdout.split(/^disks\n/mu);
  const values = new Map(
    facts.split("\n").map((line) => {
      const [name = "", ...rest] = line.split(" ");
      return [name, rest.join(" ").trim()] as const;
    }),
  );
  const text = (name: string) => values.get(name);
  const number = (name: string) => Number(text(name));
  return decode({
    hostname: text("hostname"),
    os: text("os"),
    kernel: text("kernel"),
    machine: text("machine"),
    uptimeSeconds: number("uptime"),
    cpus: number("cpus"),
    load: (text("load") ?? "").split(/\s+/u).map(Number),
    memory: {
      totalBytes: number("memoryTotal"),
      availableBytes: number("memoryAvailable"),
    },
    swap: { totalBytes: number("swapTotal"), usedBytes: number("swapUsed") },
    disks: disksIn(disks),
    ...(/^shares missing$/mu.test(disks) ? { sharesMissing: true } : {}),
  });
};

export const ReadSystemUsageImplementation = ReadSystemUsage.implement(
  Effect.gen(function* () {
    const ask = yield* makeAskHosts;

    return Effect.fn(function* ({ hosts }) {
      const { found, failed } = yield* ask({
        hosts,
        options: { script: SCRIPT, timeoutSeconds: 30 },
        read: readUsage,
      });
      return { systems: found, failed };
    });
  }),
);
