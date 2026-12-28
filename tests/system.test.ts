import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";
import { runAbility } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

/** It runs the script here, with the programs of the folder that has the name of the host. */
const SSH = `#!/bin/sh
while [ "$1" != -- ]; do shift; done
case $2 in
off) echo "No route to host" >&2; exit 255 ;;
forced) echo "Restricted shell"; exit 0 ;;
lost) echo "a text of .bashrc"; echo suco-started; echo "Broken pipe" >&2; exit 255 ;;
esac
PATH="$FAKES/$2:$PATH"
shift 2
exec sh -c "$*"
`;
const print = (text: string) => `#!/bin/sh\ncat <<'END'\n${text}\nEND\n`;

/** In the form of macOS 26. */
const MAC = {
  uname: `#!/bin/sh
case $1 in
-s) echo Darwin ;;
-n) echo mini.local ;;
-r) echo 25.1.0 ;;
-m) echo arm64 ;;
esac
`,
  getconf: print("10"),
  sw_vers: print("26.1"),
  sysctl: `#!/bin/sh
case $2 in
kern.boottime) echo "{ sec = $(($(date +%s) - 3600)), usec = 5 } Fri Dec 25 10:00:00 2026" ;;
vm.loadavg) echo "{ 1.50 2.25 3.00 }" ;;
hw.memsize) echo 17179869184 ;;
vm.swapusage) echo "total = 2.00G  used = 512.50M  free = 1535.50M  (encrypted)" ;;
esac
`,
  vm_stat: print(`Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               100000.
Pages active:                             300000.
Pages inactive:                            50000.
Pages speculative:                          1000.
Pages wired down:                         200000.`),
  df: print(`Filesystem     1024-blocks      Used Available Capacity  Mounted on
/dev/disk3s1s1   482797652  11214556 300000000     4%    /
devfs                  205       205         0   100%    /dev
/dev/disk3s6     482797652   1048584 300000000     1%    /System/Volumes/VM
/dev/disk3s5     482797652 170000000 300000000    37%    /System/Volumes/Data
map auto_home            0         0         0   100%    /System/Volumes/Data/home
//me@nas/Big%20Disk   1000       500       500    50%    /Volumes/Big Disk`),
  ps: print(`    1     0 root               0.1  12000 /sbin/launchd
  321     1 me               101.5 500000 /Applications/My App.app/Contents/MacOS/My App`),
  lsof: print(`COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
rapportd  501   me    8u  IPv4 0x1234567890abcdef      0t0  TCP *:49152 (LISTEN)
node      777   me   20u  IPv6 0xfedcba0987654321      0t0  TCP [::1]:3000 (LISTEN)`),
};
const LINUX = {
  uname: print("Linux"),
  df: print(`Filesystem       Type     1024-blocks      Used Available Capacity Mounted on
udev             devtmpfs     1000000         0   1000000       0% /dev
/dev/sda2        btrfs         100000     90000     10000      90% /
tmpfs            tmpfs        1000000      1000    999000       1% /run
/dev/sda2        btrfs         100000     90000     10000      90% /home
rpool/data       zfs           200000    100000    100000      50% /data
overlay          overlay       200000    100000    100000      50% /var/lib/docker/overlay2/a/merged
/dev/sdb1        ext4          200000    100000    100000      50% /etc/hosts
C:\\              9p            200000    100000    100000      50% /mnt/c
//nas/media      cifs          300000    300000         0     100% /mnt/my media`),
  ps: `#!/bin/sh
case "$*" in
*user=*) echo "ps: a width is missing" >&2; exit 1 ;;
*args*) cat <<'END'
      1 /sbin/init splash
    812 postgres -D /data --password=hunter2
END
;;
*) cat <<'END'
      1       0 root      0.0  12000 systemd
    812       1 postgres  2.5 900000 postgres
    900     812 postgres 30.0  40000 postgres
   1000       1 web       7.0  80000 tmux: server
END
;;
esac
`,
  ss: print(`LISTEN 0      4096       127.0.0.53%lo:53         0.0.0.0:*
LISTEN 0      511                 [::]:443           [::]:*    users:(("nginx",pid=44,fd=6),("nginx",pid=43,fd=6))
LISTEN 0      128              0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=12,fd=3))
LISTEN 0      200                    *:9000             *:*`),
};

/** A container, whose shares do not answer, and a program that prints something else. */
const OLD = {
  uname: print("Linux"),
  timeout: "#!/bin/sh\nexit 124\n",
  df: `#!/bin/sh
[ "$1" = -kPTl ] || exit 1
cat <<'END'
Filesystem       Type     1024-blocks      Used Available Capacity Mounted on
tmpfs            tmpfs         100000         0    100000       0% /run
overlay          overlay       100000     90000     10000      90% /
END
`,
  ps: "#!/bin/sh\nexit 1\n",
  ss: print("tcp LISTEN 0 4096 127.0.0.1:80 0.0.0.0:*"),
};

const K = 1024;
let folder = "";
const hosts = ["mac", "off", "linux"].map((name) => ({ name, address: name }));
const failed = [
  {
    name: "off",
    reason: "not reached: No route to host",
    problem: "not reached",
  },
];

const run = async (
  ability: string,
  input: Readonly<Record<string, unknown>>,
) => {
  const { exitCode, output } = await runAbility(ability, input, {
    folder,
    env: { PATH: `${folder}:${process.env["PATH"] ?? ""}`, FAKES: folder },
  });
  expect(exitCode).toBe(0);
  return output;
};

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "suco-system-"));
  addFor(folder, "system");
  for (const [place, programs] of Object.entries({
    ".": { ssh: SSH },
    mac: MAC,
    linux: LINUX,
    old: OLD,
    noLsof: {
      uname: print("Darwin"),
      lsof: "#!/bin/sh\necho 'lsof: not found' >&2\nexit 127\n",
    },
    bad: { getconf: "#!/bin/sh\nexit 1\n" },
  })) {
    for (const [name, text] of Object.entries(programs)) {
      const path = join(folder, place, name);
      await Bun.write(path, text);
      chmodSync(path, 0o700);
    }
  }
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

test("read-system-usage knows this computer", () => {
  const some = expect.any(Number);
  const text = expect.stringMatching(/./u);
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [process.execPath, MAIN, "run", "read-system-usage", "--input", "-"],
    {
      cwd: folder,
      env: {
        PATH: `${folder}:${process.env["PATH"] ?? ""}`,
        HOME: folder,
        FAKES: folder,
        SUCO_DATA: "memory",
      },
      stdin: new TextEncoder().encode("{}"),
    },
  );
  expect({ stderr: String(stderr), exitCode }).toEqual({
    stderr: "",
    exitCode: 0,
  });
  const output = Schema.decodeSync(Schema.fromJsonString(Schema.Json))(
    String(stdout),
  );
  expect(output).toEqual({
    hosts: [
      {
        name: "this computer",
        hostname: hostname(),
        os: text,
        kernel: text,
        machine: text,
        uptimeSeconds: some,
        cpus: some,
        load: [some, some, some],
        memory: { totalBytes: some, availableBytes: some },
        swap: { totalBytes: some, usedBytes: some },
        disks: expect.arrayContaining([
          expect.objectContaining({ mount: "/", totalBytes: some }),
        ]),
      },
    ],
    failed: [],
  });
});

test("read-system-usage gives the real disks of each host, each one time", async () => {
  const onMac = { totalBytes: 482_797_652 * K, availableBytes: 3e8 * K };
  expect(await run("read-system-usage", { hosts })).toEqual({
    hosts: [
      {
        name: "mac",
        hostname: "mini.local",
        os: "macOS 26.1",
        kernel: "25.1.0",
        machine: "arm64",
        uptimeSeconds: expect.closeTo(3600, -2),
        cpus: 10,
        load: [1.5, 2.25, 3],
        memory: { totalBytes: 2 ** 34, availableBytes: 151_000 * 16_384 },
        swap: { totalBytes: 2 ** 31, usedBytes: 512.5 * K * K },
        disks: [
          {
            mount: "/",
            source: "/dev/disk3s1s1",
            ...onMac,
            usedBytes: 11_214_556 * K,
            usedPercent: 4,
          },
          {
            mount: "/System/Volumes/Data",
            source: "/dev/disk3s5",
            ...onMac,
            usedBytes: 17e7 * K,
            usedPercent: 37,
          },
          {
            mount: "/Volumes/Big Disk",
            source: "//me@nas/Big%20Disk",
            totalBytes: 1000 * K,
            usedBytes: 500 * K,
            availableBytes: 500 * K,
            usedPercent: 50,
          },
        ],
      },
      expect.objectContaining({
        name: "linux",
        disks: [
          expect.objectContaining({ mount: "/", kind: "btrfs" }),
          expect.objectContaining({ mount: "/data", source: "rpool/data" }),
          expect.objectContaining({ mount: "/mnt/c", kind: "9p" }),
          {
            mount: "/mnt/my media",
            source: "//nas/media",
            kind: "cifs",
            totalBytes: 3e5 * K,
            usedBytes: 3e5 * K,
            availableBytes: 0,
            usedPercent: 100,
          },
        ],
      }),
    ],
    failed,
  });
});

test("find-processes gives the first ones that fit, and arguments only if you ask", async () => {
  expect(await run("find-processes", { hosts, limit: 1 })).toEqual({
    hosts: [
      {
        name: "mac",
        processes: [
          {
            pid: 321,
            parent: 1,
            user: "me",
            cpuPercent: 101.5,
            memoryBytes: 5e5 * K,
            program: "My App",
          },
        ],
        found: 2,
      },
      {
        name: "linux",
        processes: [
          {
            pid: 900,
            parent: 812,
            user: "postgres",
            cpuPercent: 30,
            memoryBytes: 4e4 * K,
            program: "postgres",
          },
        ],
        found: 4,
      },
    ],
    failed,
  });

  const linux = hosts.slice(2);
  const input = { hosts: linux, program: "POST", order: "memory" };
  const [first, second] = [
    { pid: 812, program: "postgres" },
    { pid: 900, program: "postgres" },
  ];
  const usual = await run("find-processes", input);
  expect(usual).toMatchObject({
    hosts: [{ processes: [first, second], found: 2 }],
  });
  expect(JSON.stringify(usual)).not.toContain("hunter2");
  const secret = "postgres -D /data --password=hunter2";
  expect(
    await run("find-processes", { ...input, arguments: true }),
  ).toMatchObject({
    hosts: [{ processes: [{ ...first, arguments: secret }, second] }],
  });
  expect(
    await run("find-processes", { hosts: linux, user: "web" }),
  ).toMatchObject({
    hosts: [{ processes: [{ program: "tmux: server" }], found: 1 }],
  });
});

test("read-open-ports gives each port with its address and its program", async () => {
  expect(await run("read-open-ports", { hosts })).toEqual({
    hosts: [
      {
        name: "mac",
        ports: [
          { port: 3000, address: "[::1]", program: "node", pid: 777 },
          { port: 49_152, address: "*", program: "rapportd", pid: 501 },
        ],
      },
      {
        name: "linux",
        ports: [
          { port: 22, address: "0.0.0.0", program: "sshd", pid: 12 },
          { port: 53, address: "127.0.0.53%lo" },
          { port: 443, address: "[::]", program: "nginx", pid: 44 },
          { port: 9000, address: "*" },
        ],
      },
    ],
    failed,
  });
});

test("a host with an old or another system says what is missing", async () => {
  const input = { hosts: [{ name: "old", address: "old" }] };
  expect(await run("read-system-usage", input)).toMatchObject({
    hosts: [
      {
        disks: [{ mount: "/", source: "overlay", usedPercent: 90 }],
        sharesMissing: true,
      },
    ],
    failed: [],
  });
  // It must not say that there are no CPUs.
  const bad = { hosts: [{ name: "bad", address: "bad" }] };
  expect(await run("read-system-usage", bad)).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining('["cpus"]') }],
  });
  expect(await run("find-processes", input)).toEqual({
    hosts: [],
    failed: [
      {
        name: "old",
        reason: "This needs the program ps, of the package procps",
      },
    ],
  });
  expect(await run("read-open-ports", input)).toEqual({
    hosts: [],
    failed: [
      {
        name: "old",
        reason: expect.stringContaining("Suco cannot read its answer"),
      },
    ],
  });
});

test("a host whose connection breaks can still be at work", async () => {
  const input = {
    hosts: ["lost", "forced", "noLsof"].map((name) => ({
      name,
      address: name,
    })),
  };
  expect(await run("read-open-ports", input)).toEqual({
    hosts: [],
    failed: [
      {
        name: "lost",
        reason: "connection lost: Broken pipe",
        problem: "connection lost",
      },
      // Its key can only run one program, which is not the script.
      {
        name: "forced",
        reason: "not reached: Restricted shell",
        problem: "not reached",
      },
      { name: "noLsof", reason: "lsof: not found" },
    ],
  });
});
