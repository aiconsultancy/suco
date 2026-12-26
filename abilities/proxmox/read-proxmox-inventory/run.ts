import { Effect } from "effect";
import { isYes, makeAskProxmox } from "../_proxmox/index.ts";
import { ReadProxmoxInventory } from "./contract.ts";
import { Addresses, Cluster, Resource } from "./replies.ts";

const READ_CLUSTER = `printf '{"status":'
ask get /cluster/status --output-format json
printf ',"resources":'
ask get /cluster/resources --output-format json
printf '}'
`;

/** Each `pvesh` takes about a second of a CPU. */
const AT_ONCE = 4;

/** Ask each guest, some at the same time. One that does not answer gives null. */
const readAddresses = (
  paths: ReadonlyArray<readonly [number, string]>,
) => `d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
trap 'exit 129' HUP INT TERM
export d
xargs -n 2 -P ${String(AT_ONCE)} sh -c '
  timeout 10 pvesh get "$1" --output-format json >"$d/$0" 2>/dev/null && [ -s "$d/$0" ] || echo null >"$d/$0"
' <<'GUESTS'
${paths.map(([id, path]) => `${String(id)} ${path}`).join("\n")}
GUESTS
comma=
printf '['
for f in "$d"/*; do
  printf '%s{"id":%s,"found":%s}' "$comma" "\${f##*/}" "$(cat "$f")"
  comma=,
done
printf ']'
`;

type Resource = typeof Resource.Type;
const isGuest = ({ type }: Resource) => type === "qemu" || type === "lxc";

const cpuOf = ({ cpu, maxcpu }: Resource) => ({
  ...(maxcpu === undefined ? {} : { cpus: maxcpu }),
  ...(cpu === undefined ? {} : { cpuLoad: cpu }),
});
const memoryOf = ({ mem = 0, maxmem }: Resource) =>
  maxmem === undefined ? {} : { memory: { used: mem, total: maxmem } };
const diskOf = ({ disk = 0, maxdisk }: Resource) =>
  maxdisk === undefined ? {} : { disk: { used: disk, total: maxdisk } };

/** Leave out the addresses that a guest uses only for itself or on its own link. */
const isUseful = (address: string) => !/^(?:127\.|::1$|fe80:)/iu.test(address);

const addressesIn = (found: (typeof Addresses.Type)[number]["found"]) => {
  const interfaces =
    found === null || !("result" in found) ? found : found.result;
  const all = (interfaces ?? []).flatMap((one) => [
    one.inet?.split("/")[0],
    one.inet6?.split("/")[0],
    ...(one["ip-addresses"] ?? []).map((address) => address["ip-address"]),
  ]);
  return [...new Set(all.filter((one) => one !== undefined))].filter(isUseful);
};

export const ReadProxmoxInventoryImplementation =
  ReadProxmoxInventory.implement(
    Effect.gen(function* () {
      const askProxmox = yield* makeAskProxmox;

      return Effect.fn(function* ({ addresses = false, ...given }) {
        const ask = askProxmox(given);
        const { status, resources } = yield* ask(READ_CLUSTER, Cluster);
        const cluster = status.find(({ type }) => type === "cluster");
        const guests = resources.filter(isGuest);
        const paths = guests.flatMap(({ node, type, vmid, status: state }) => {
          if (!addresses || state !== "running" || !node || !vmid) {
            return [];
          }
          const last =
            type === "lxc" ? "interfaces" : "agent/network-get-interfaces";
          return [[vmid, `/nodes/${node}/${type}/${vmid}/${last}`] as const];
        });
        const found = new Map(
          paths.length === 0
            ? []
            : (yield* ask(readAddresses(paths), Addresses)).map((one) => [
                one.id,
                addressesIn(one.found),
              ]),
        );

        return {
          cluster: cluster
            ? { name: cluster.name, quorate: isYes(cluster.quorate) }
            : null,
          nodes: resources
            .filter(({ type }) => type === "node")
            .map((one) => {
              const { node: name = "" } = one;
              const address = status.find(
                (other) => other.type === "node" && other.name === name,
              )?.ip;
              return {
                name,
                online: one.status === "online",
                ...(address === undefined ? {} : { address }),
                ...cpuOf(one),
                ...memoryOf(one),
                ...diskOf(one),
              };
            }),
          guests: guests.map((one) => {
            const { vmid: id = 0, node = "", type, tags = "", maxdisk } = one;
            const own = found.get(id);
            return {
              id,
              node,
              kind: type === "lxc" ? ("container" as const) : ("vm" as const),
              name: one.name ?? String(id),
              status: one.status ?? "unknown",
              template: isYes(one.template),
              tags: tags.split(/[;, ]+/u).filter(Boolean),
              ...cpuOf(one),
              ...memoryOf(one),
              ...(maxdisk === undefined ? {} : { diskBytes: maxdisk }),
              ...(own === undefined ? {} : { addresses: own }),
            };
          }),
          storages: resources
            .filter(({ type }) => type === "storage")
            .map((one) => ({
              name: one.storage ?? "",
              node: one.node ?? "",
              ...(one.plugintype === undefined ? {} : { kind: one.plugintype }),
              shared: isYes(one.shared),
              status: one.status ?? "unknown",
              ...diskOf(one),
            })),
        };
      });
    }),
  );
