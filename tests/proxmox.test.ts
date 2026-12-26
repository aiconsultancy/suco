import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

const GB = 1024 ** 3;
const node = (name: string, more = {}) => ({
  id: `node/${name}`,
  type: "node",
  node: name,
  status: "online",
  ...more,
});
const guest = (type: string, vmid: number, more = {}) => ({
  id: `${type}/${String(vmid)}`,
  type,
  vmid,
  node: "pve1",
  name: `guest-${String(vmid)}`,
  status: "running",
  template: 0,
  maxcpu: 2,
  cpu: 0.25,
  mem: GB,
  maxmem: 4 * GB,
  disk: 0,
  maxdisk: 32 * GB,
  ...more,
});
/** In the form of the documentation of the API, with 1 for a yes, and as Perl can give it. */
const REPLIES: Readonly<Record<string, unknown>> = {
  "/cluster/status": [
    {
      type: "cluster",
      id: "cluster",
      name: "home",
      nodes: 2,
      quorate: 1,
      version: 4,
    },
    {
      type: "node",
      id: "node/pve1",
      name: "pve1",
      ip: "192.0.2.1",
      online: 1,
      local: 1,
      nodeid: 1,
    },
    {
      type: "node",
      id: "node/pve2",
      name: "pve2",
      ip: "192.0.2.2",
      online: 0,
      nodeid: 2,
    },
  ],
  "/cluster/resources": [
    node("pve1", {
      maxcpu: 16,
      cpu: 0.1,
      mem: 8 * GB,
      maxmem: 64 * GB,
      disk: GB,
      maxdisk: 100 * GB,
    }),
    node("pve2", { status: "offline", cpu: null, maxmem: null }),
    guest("lxc", 103, {
      name: "homebridge",
      tags: "proxmox-helper-scripts;home",
    }),
    guest("qemu", 201, { name: "mk8s-node1", tags: null, mem: String(GB) }),
    guest("qemu", 202, { name: "no-agent" }),
    guest("qemu", 203, {
      name: "off",
      status: "stopped",
      cpu: 0,
      // A node can leave this out.
      mem: undefined,
    }),
    guest("qemu", 204, { name: "agent-refuses", cpu: "0.25" }),
    guest("qemu", 9000, { name: undefined, status: "stopped", template: 1 }),
    {
      type: "storage",
      id: "storage/pve1/local",
      storage: "local",
      node: "pve1",
      plugintype: "dir",
      shared: 0,
      status: "available",
      disk: GB,
      maxdisk: 90 * GB,
    },
    {
      type: "storage",
      id: "storage/pve1/nas",
      storage: "nas",
      node: "pve1",
      plugintype: "nfs",
      shared: 1,
      status: "unknown",
    },
    { type: "pool", id: "/pool/x", pool: "x" },
    {
      type: "sdn",
      id: "sdn/pve1/localnetwork",
      node: "pve1",
      sdn: "localnetwork",
      status: "ok",
    },
  ],
  "/nodes/pve1/lxc/103/interfaces": [
    {
      name: "lo",
      inet: "127.0.0.1/8",
      inet6: "::1/128",
      hwaddr: "00:00:00:00:00:00",
    },
    {
      name: "eth0",
      inet: "192.0.2.30/24",
      inet6: "fe80::1/64",
      hwaddr: "bc:24:11:00:00:01",
      "ip-addresses": [
        { "ip-address": "192.0.2.30", "ip-address-type": "inet", prefix: 24 },
        {
          "ip-address": "2001:db8::30",
          "ip-address-type": "inet6",
          prefix: 64,
        },
      ],
    },
  ],
  "/nodes/pve1/qemu/201/agent/network-get-interfaces": {
    result: [
      {
        name: "lo",
        "ip-addresses": [
          { "ip-address": "127.0.0.1", "ip-address-type": "ipv4", prefix: 8 },
        ],
      },
      {
        name: "eth0",
        "ip-addresses": [
          { "ip-address": "192.0.2.41", "ip-address-type": "ipv4", prefix: 24 },
        ],
      },
      { name: "tailscale0", "ip-addresses": null },
    ],
  },
  "/nodes/pve1/qemu/204/agent/network-get-interfaces": {
    result: { error: { class: "GenericError", desc: "Command disabled" } },
  },
};

const SSH = `#!/bin/sh
echo "$*" >>"$FAKES/log"
while [ "$1" != -- ]; do shift; done
shift 2
exec sh -c "$*"
`;
const PVESH = `#!/bin/sh
echo "pvesh $*" >>"$FAKES/log"
[ "$1 $3 $4" = "get --output-format json" ] || exit 9
file="$FAKES/replies$(echo "$2" | tr / _)"
[ -e "$file" ] || { echo "QEMU guest agent is not running" >&2; exit 255; }
cat "$file"
`;

let folder = "";
const write = async (name: string, text: string) => {
  await Bun.write(join(folder, name), text);
  chmodSync(join(folder, name), 0o700);
};
const reply = (path: string, value: unknown) =>
  write(`replies${path.replaceAll("/", "_")}`, JSON.stringify(value));

const run = (input: Readonly<Record<string, unknown>>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [process.execPath, MAIN, "run", "read-proxmox-inventory", "--input", "-"],
    {
      cwd: folder,
      env: {
        PATH: `${folder}:${process.env["PATH"] ?? ""}`,
        HOME: folder,
        FAKES: folder,
        SUCO_DATA: "memory",
      },
      stdin: new TextEncoder().encode(JSON.stringify(input)),
    },
  );
  const output: unknown = JSON.parse(String(exitCode === 0 ? stdout : stderr));
  return output;
};

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "suco-proxmox-"));
  addFor(folder, "proxmox");
  await write("ssh", SSH);
  await write("pvesh", PVESH);
  await write("sudo", '#!/bin/sh\n[ "$1" = -n ] && shift\nexec "$@"\n');
  for (const [path, value] of Object.entries(REPLIES)) {
    await reply(path, value);
  }
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const usual = {
  template: false,
  tags: [],
  cpus: 2,
  cpuLoad: 0.25,
  memory: { used: GB, total: 4 * GB },
  diskBytes: 32 * GB,
};
const onPve1 = (id: number, kind: string, name: string, more = {}) => ({
  id,
  node: "pve1",
  kind,
  name,
  status: "running",
  ...usual,
  ...more,
});

test("read-proxmox-inventory gives the cluster, its nodes, guests and storages", () => {
  const input = { address: "pve1", user: "homelab", sudo: true };
  const off = {
    status: "stopped",
    cpuLoad: 0,
    memory: { used: 0, total: 4 * GB },
  };
  const guests = [
    onPve1(103, "container", "homebridge", {
      tags: ["proxmox-helper-scripts", "home"],
    }),
    onPve1(201, "vm", "mk8s-node1"),
    onPve1(202, "vm", "no-agent"),
    onPve1(203, "vm", "off", off),
    onPve1(204, "vm", "agent-refuses"),
    onPve1(9000, "vm", "9000", { status: "stopped", template: true }),
  ];
  expect(run(input)).toEqual({
    cluster: { name: "home", quorate: true },
    nodes: [
      {
        name: "pve1",
        online: true,
        address: "192.0.2.1",
        cpus: 16,
        cpuLoad: 0.1,
        memory: { used: 8 * GB, total: 64 * GB },
        disk: { used: GB, total: 100 * GB },
      },
      { name: "pve2", online: false, address: "192.0.2.2" },
    ],
    guests,
    storages: [
      {
        name: "local",
        node: "pve1",
        kind: "dir",
        shared: false,
        status: "available",
        disk: { used: GB, total: 90 * GB },
      },
      {
        name: "nas",
        node: "pve1",
        kind: "nfs",
        shared: true,
        status: "unknown",
      },
    ],
  });
  const log = readFileSync(join(folder, "log"), "utf8");
  expect(log).toContain("User=homelab");
  expect(log).toContain("sudo -n sh");

  // Only guests that run are asked, and one that does not answer has none.
  const found = new Map([
    [103, ["192.0.2.30", "2001:db8::30"]],
    [201, ["192.0.2.41"]],
    [202, []],
    [204, []],
  ]);
  expect(run({ ...input, addresses: true })).toMatchObject({
    guests: guests.map((one) => {
      const addresses = found.get(one.id);
      return addresses === undefined ? one : { ...one, addresses };
    }),
  });
  const after = readFileSync(join(folder, "log"), "utf8");
  expect(after).not.toContain("/nodes/pve1/qemu/203");
  // It changes nothing.
  expect(after).not.toMatch(/pvesh (?!get )/u);
}, 60_000);

test("read-proxmox-inventory asks no guest if it has no place for the answers", async () => {
  await write("log", "");
  const real = Bun.which("mktemp") ?? "";
  await write(
    "mktemp",
    `#!/bin/sh\n[ "$1" = -d ] && { echo "no space left" >&2; exit 1; }\nexec ${real} "$@"\n`,
  );
  // Else the answers would go to files in the root folder.
  expect(run({ address: "pve1", addresses: true })).toMatchObject({
    error: { _tag: "ProxmoxFailed", reason: "no space left" },
  });
  expect(readFileSync(join(folder, "log"), "utf8")).not.toContain("/lxc/");
  rmSync(join(folder, "mktemp"));
}, 60_000);

test("read-proxmox-inventory works without a cluster, and says what is wrong", async () => {
  await reply("/cluster/status", [
    { type: "node", name: "alone", ip: "192.0.2.9", online: 1 },
  ]);
  await reply("/cluster/resources", [
    node("alone"),
    guest("qemu", 7, { node: undefined }),
  ]);
  await write("log", "");
  expect(run({ address: "alone", addresses: true })).toEqual({
    cluster: null,
    nodes: [{ name: "alone", online: true, address: "192.0.2.9" }],
    guests: [{ ...onPve1(7, "vm", "guest-7"), node: "" }],
    storages: [],
  });
  expect(readFileSync(join(folder, "log"), "utf8")).not.toContain("/nodes/");
  const failure = (reason: string) => ({
    error: {
      _tag: "ProxmoxFailed",
      address: "alone",
      reason: expect.stringContaining(reason),
    },
  });
  await reply("/cluster/resources", [node("a b; reboot")]);
  expect(run({ address: "alone" })).toMatchObject(failure("resources"));
  await write("pvesh", "#!/bin/sh\necho 'permission denied' >&2\nexit 13\n");
  expect(run({ address: "alone" })).toMatchObject(failure("permission denied"));
  await write("ssh", "#!/bin/sh\necho 'no route' >&2\nexit 255\n");
  expect(run({ address: "alone" })).toMatchObject(
    failure("not reached: no route"),
  );
}, 60_000);
