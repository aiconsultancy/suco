import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

interface Snapshot {
  readonly name: string;
  readonly description?: string;
  readonly snaptime?: number;
  readonly vmstate?: number;
}
interface World {
  readonly guests: ReadonlyArray<object>;
  readonly status: Record<string, string>;
  readonly snapshots: Record<string, ReadonlyArray<Snapshot>>;
  /** How often a guest says that a task has it. */
  readonly locked: number;
  /** A guest that does not hear that it should stop, a full disk, or a task that does nothing. */
  readonly problem: "" | "deaf" | "full" | "lazy";
}

/** A cluster of two nodes that keeps its state in a file, and answers as `pvesh` does. */
const PVESH = `#!${process.execPath}
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const dir = process.env.FAKES;
const world = JSON.parse(readFileSync(dir + "/world", "utf8"));
const [method, path, ...args] = process.argv.slice(2);
appendFileSync(dir + "/log", [method, path, ...args].join(" ") + "\\n");
const flag = (name) => { const i = args.indexOf("--" + name); return i < 0 ? undefined : args[i + 1]; };
// Like Perl, it ends with 255.
const fail = (text) => { console.error(text); process.exit(255); };
const give = (value) => console.log(JSON.stringify(value));
if (path === "/cluster/resources") { give(world.guests); process.exit(); }
const [, node, type, id, ...rest] = path.split("/").slice(1);
const place = rest.join("/");
const lazy = world.problem === "lazy";
if (method === "get" && place === "status/current") {
  const lock = world.locked > 0 ? { lock: "snapshot" } : {};
  world.locked--;
  give({ vmid: Number(id), qmpstatus: "running", ...lock, status: world.status[id] });
} else if (method === "get" && place === "snapshot") {
  give([...world.snapshots[id], { name: "current", description: "You are here!", running: 1 }]);
} else if (place === "status/start") {
  if (!lazy) world.status[id] = "running";
  console.log("UPID:" + node + ":0001:start");
} else if (place === "status/shutdown") {
  if (world.problem === "deaf" && !flag("forceStop")) fail("VM quit/powerdown failed - got timeout");
  if (!lazy) world.status[id] = "stopped";
} else if (method === "create" && place === "snapshot") {
  if (world.problem === "full") fail("snapshot feature is not available");
  if (!lazy) world.snapshots[id].push({ name: flag("snapname"), description: (flag("description") ?? "") + "\\n", snaptime: 1798300000, ...(flag("vmstate") ? { vmstate: 1 } : {}) });
} else if (method === "create" && place.endsWith("/rollback")) {
  world.status[id] = flag("start") === "1" ? "running" : "stopped";
} else if (method === "delete") {
  if (!lazy) world.snapshots[id] = world.snapshots[id].filter(({ name }) => name !== rest[1]);
} else fail("no " + method + " " + path);
writeFileSync(dir + "/world", JSON.stringify(world));
`;
const SSH = `#!/bin/sh
while [ "$1" != -- ]; do shift; done
shift 2
exec sh -c "$*"
`;

const folder = mkdtempSync(join(tmpdir(), "suco-guests-"));
const write = (name: string, text: string) => {
  writeFileSync(join(folder, name), text);
  chmodSync(join(folder, name), 0o700);
};
const guest = (type: string, vmid: number, name: string, node = "pve1") => ({
  type,
  vmid,
  name,
  node,
});
const WORLD: World = {
  guests: [
    guest("lxc", 103, "homebridge"),
    guest("qemu", 201, "mk8s-node1", "pve2"),
    guest("qemu", 301, "twin"),
    guest("qemu", 302, "twin"),
  ],
  status: { 103: "running", 201: "stopped", 301: "stopped", 302: "stopped" },
  snapshots: {
    103: [
      { name: "second", snaptime: 1798200000 },
      { name: "first", snaptime: 1798100000, description: "clean\n" },
    ],
    201: [],
  },
  locked: 0,
  problem: "",
};
const make = (change: Partial<World> = {}) => {
  write("world", JSON.stringify({ ...WORLD, ...change }));
};
const world = () => {
  const now: World = JSON.parse(readFileSync(join(folder, "world"), "utf8"));
  return now;
};
/** What was changed. */
const changes = () =>
  readFileSync(join(folder, "log"), "utf8")
    .split("\n")
    .filter((line) => /^(?:create|delete) /u.test(line));

beforeEach(() => {
  write("ssh", SSH);
  write("pvesh", PVESH);
  // No test has to wait.
  write("sleep", "#!/bin/sh\n");
  write("seq", "#!/bin/sh\necho 1 2 3 4 5\n");
  write("log", "");
  make();
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const run = (name: string, input: Readonly<Record<string, unknown>>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [process.execPath, MAIN, "run", name, "--input", "-"],
    {
      cwd: folder,
      env: {
        PATH: `${folder}:${process.env["PATH"] ?? ""}`,
        HOME: folder,
        FAKES: folder,
        SUCO_DATA: "memory",
      },
      stdin: new TextEncoder().encode(
        JSON.stringify({ address: "pve1", ...input }),
      ),
    },
  );
  const output: unknown = JSON.parse(String(exitCode === 0 ? stdout : stderr));
  return output;
};
const HOMEBRIDGE = {
  id: 103,
  name: "homebridge",
  node: "pve1",
  kind: "container",
};
const NODE1 = { id: 201, name: "mk8s-node1", node: "pve2", kind: "vm" };
const failure = (reason: string) => ({
  error: { _tag: "ProxmoxFailed", reason: expect.stringContaining(reason) },
});

test("a guest starts and stops once, on the node where it is", () => {
  expect(run("start-proxmox-guest", { guest: "mk8s-node1" })).toEqual({
    ...NODE1,
    changed: true,
  });
  expect(run("start-proxmox-guest", { guest: 201 })).toEqual({
    ...NODE1,
    changed: false,
  });
  expect(run("stop-proxmox-guest", { guest: "201" })).toEqual({
    ...NODE1,
    changed: true,
  });
  expect(run("stop-proxmox-guest", { guest: 201 })).toMatchObject({
    changed: false,
  });
  expect(changes()).toEqual([
    "create /nodes/pve2/qemu/201/status/start",
    "create /nodes/pve2/qemu/201/status/shutdown --timeout 180",
  ]);
  expect(world().status).toEqual(WORLD.status);
}, 60_000);

test("a guest that does not stop is turned off only with force", () => {
  make({ problem: "deaf" });
  // It was reached, also if `pvesh` ends as `ssh` does without a connection.
  expect(run("stop-proxmox-guest", { guest: 103 })).toEqual({
    _tag: "AbilityFailed",
    ability: "stop-proxmox-guest",
    error: {
      _tag: "ProxmoxFailed",
      address: "pve1",
      reason: "VM quit/powerdown failed - got timeout",
    },
  });
  expect(world().status["103"]).toBe("running");
  expect(run("stop-proxmox-guest", { guest: 103, force: true })).toEqual({
    ...HOMEBRIDGE,
    changed: true,
  });
}, 60_000);

test("no guest is touched if it is not clear which one", () => {
  for (const wrong of ["twin", "homebridg", 999]) {
    expect(run("stop-proxmox-guest", { guest: wrong })).toMatchObject({
      error: {
        _tag: "GuestNotFound",
        guest: String(wrong),
        guests: ["103 homebridge", "201 mk8s-node1", "301 twin", "302 twin"],
      },
    });
  }
  expect(changes()).toEqual([]);
}, 60_000);

test("a snapshot can be made, listed, restored and deleted", () => {
  const first = {
    name: "first",
    time: "2026-12-24T08:13:20.000Z",
    description: "clean",
    withMemory: false,
  };
  const second = {
    name: "second",
    time: "2026-12-25T12:00:00.000Z",
    withMemory: false,
  };
  expect(run("read-proxmox-snapshots", { guest: "homebridge" })).toEqual({
    ...HOMEBRIDGE,
    snapshots: [first, second],
  });

  // Proxmox is at work for some time.
  make({ locked: 3 });
  const description = `it's $(id) "before"`;
  const made = {
    name: "before-upgrade",
    time: "2026-12-26T15:46:40.000Z",
    description,
    withMemory: true,
  };
  const input = { guest: 201, snapshot: "before-upgrade" };
  expect(
    run("create-proxmox-snapshot", { ...input, description, withMemory: true }),
  ).toEqual({ ...NODE1, snapshot: made });
  expect(run("restore-proxmox-snapshot", input)).toEqual({
    ...NODE1,
    snapshot: made,
    status: "stopped",
  });
  expect(
    run("restore-proxmox-snapshot", { ...input, start: true }),
  ).toMatchObject({ status: "running" });
  expect(run("delete-proxmox-snapshot", input)).toEqual({
    ...NODE1,
    deleted: made,
  });
  const path = "/nodes/pve2/qemu/201/snapshot";
  expect(changes().map((line) => line.trim())).toEqual([
    `create ${path} --snapname before-upgrade --description ${description} --vmstate 1`,
    `create ${path}/before-upgrade/rollback`,
    `create ${path}/before-upgrade/rollback --start 1`,
    `delete ${path}/before-upgrade`,
  ]);
}, 60_000);

test("nothing is lost for a snapshot that is not there", () => {
  for (const name of ["restore-proxmox-snapshot", "delete-proxmox-snapshot"]) {
    expect(run(name, { guest: 103, snapshot: "third" })).toMatchObject({
      error: { _tag: "SnapshotNotFound", snapshots: ["first", "second"] },
    });
    for (const snapshot of ["current", "a b", "x; reboot", "-x"]) {
      expect(run(name, { guest: 103, snapshot })).not.toHaveProperty("id");
    }
  }
  expect(changes()).toEqual([]);
}, 60_000);

test("a task that fails, or does nothing, is not a success", () => {
  const snapshot = { guest: 103, snapshot: "new" };
  make({ problem: "full" });
  expect(run("create-proxmox-snapshot", snapshot)).toMatchObject(
    failure("snapshot feature is not available"),
  );
  make({ problem: "lazy" });
  for (const [name, input, reason] of [
    ["create-proxmox-snapshot", snapshot, "no snapshot new"],
    [
      "delete-proxmox-snapshot",
      { guest: 103, snapshot: "first" },
      "still has the snapshot first",
    ],
    ["start-proxmox-guest", { guest: 201 }, "is stopped after its start"],
    ["stop-proxmox-guest", { guest: 103 }, "is running after its shutdown"],
  ] as const) {
    expect(run(name, input)).toMatchObject(failure(reason));
  }
  make({ locked: 10_000 });
  expect(run("create-proxmox-snapshot", snapshot)).toMatchObject(
    failure("still at work"),
  );
}, 120_000);
