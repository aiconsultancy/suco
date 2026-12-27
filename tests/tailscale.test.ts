import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CheckTailscaleConnection } from "../abilities/tailscale/check-tailscale-connection/contract.ts";
import { ReadTailscaleDevices } from "../abilities/tailscale/read-tailscale-devices/contract.ts";
import { ReadTailscaleSettings } from "../abilities/tailscale/read-tailscale-settings/contract.ts";
import { addFor } from "./fixtures/add.ts";

// Each test starts Suco some times, and a busy computer needs more than the usual 5 seconds for that.
setDefaultTimeout(60_000);

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

/** A `tailscale` that gives the answers in FAKES, and keeps the arguments that it got. */
const TAILSCALE = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const dir = process.env.FAKES;
const args = process.argv.slice(2);
appendFileSync(dir + "/log", args.join(" ") + "\\n");
const answer = (name) => {
  if (existsSync(dir + "/" + name + ".out")) {
    process.stdout.write(readFileSync(dir + "/" + name + ".out", "utf8"));
  }
  if (existsSync(dir + "/" + name + ".err")) {
    process.stderr.write(readFileSync(dir + "/" + name + ".err", "utf8"));
  }
  if (existsSync(dir + "/" + name + ".code")) {
    process.exit(Number(readFileSync(dir + "/" + name + ".code", "utf8")));
  }
  process.exit(0);
};
if (args[0] === "status" && args[1] === "--json") answer("status");
else if (args[0] === "ping") answer("ping");
else if (args[0] === "dns" && args[1] === "status" && args[2] === "--json") answer("dns");
else {
  console.error("unexpected arguments: " + args.join(" "));
  process.exit(1);
}
`;

const folder = mkdtempSync(join(tmpdir(), "suco-tailscale-"));
const home = join(folder, "home");
const bin = join(folder, "bin");
const emptyBin = join(folder, "empty");
const fakes = join(folder, "fakes");

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

const setAnswer = (
  name: string,
  { out, err, code }: { out?: string; err?: string; code?: number },
) => {
  for (const suffix of [".out", ".err", ".code"]) {
    rmSync(join(fakes, name + suffix), { force: true });
  }
  if (out !== undefined) {
    writeFileSync(join(fakes, `${name}.out`), out);
  }
  if (err !== undefined) {
    writeFileSync(join(fakes, `${name}.err`), err);
  }
  if (code !== undefined) {
    writeFileSync(join(fakes, `${name}.code`), String(code));
  }
};

const json = (value: unknown) => `${JSON.stringify(value)}\n`;

const NOW = Date.now();
const isoDays = (days: number) =>
  new Date(NOW + days * 86_400_000).toISOString();

const device = (
  name: string,
  more: Readonly<Record<string, unknown>> = {},
) => ({
  ID: `n-${name}`,
  HostName: name,
  DNSName: `${name}.tail.example.ts.net.`,
  OS: "linux",
  TailscaleIPs: [`100.64.0.${String(name.length)}`],
  Online: true,
  LastSeen: "0001-01-01T00:00:00Z",
  Expired: false,
  ...more,
});

const statusWith = (more: Readonly<Record<string, unknown>> = {}) => ({
  Version: "1.104.2",
  TUN: true,
  BackendState: "Running",
  TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::1"],
  Self: {
    ...device("laptop", {
      ID: "n-laptop",
      TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::1"],
      KeyExpiry: isoDays(60),
    }),
  },
  Health: [],
  CurrentTailnet: {
    Name: "tail.example",
    StableID: "s1",
    MagicDNSSuffix: "tail.example.ts.net",
    MagicDNSEnabled: true,
  },
  ExitNodeStatus: null,
  Peer: {},
  ...more,
});

const env = (more: Readonly<Record<string, string>> = {}) => ({
  PATH: `${bin}:${process.env["PATH"] ?? ""}`,
  HOME: home,
  FAKES: fakes,
  SUCO_DATA: "memory",
  ...more,
});

const run = (
  name: string,
  input: Readonly<Record<string, unknown>> = {},
  more: Readonly<Record<string, string>> = {},
) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [process.execPath, MAIN, "run", name, "--input", JSON.stringify(input)],
    { cwd: home, env: env(more) },
  );
  const output: unknown = JSON.parse(String(exitCode === 0 ? stdout : stderr));
  return output;
};

const log = () =>
  existsSync(join(fakes, "log"))
    ? readFileSync(join(fakes, "log"), "utf8").trim().split("\n")
    : [];

beforeAll(() => {
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(emptyBin, { recursive: true });
  mkdirSync(fakes, { recursive: true });
  write(join(bin, "tailscale"), TAILSCALE);
  chmodSync(join(bin, "tailscale"), 0o755);
  addFor(home, "tailscale");
});

beforeEach(() => {
  rmSync(fakes, { recursive: true, force: true });
  mkdirSync(fakes, { recursive: true });
  setAnswer("status", { out: json(statusWith()) });
  setAnswer("dns", {
    out: json({
      TailscaleDNS: true,
      CurrentTailnet: {
        MagicDNSEnabled: true,
        MagicDNSSuffix: "tail.example.ts.net",
      },
      SearchDomains: [],
      SplitDNSRoutes: {},
      SystemDNSError: "",
    }),
  });
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

test("the descriptions ask the question in at most two sentences", () => {
  for (const contract of [
    ReadTailscaleDevices.contract,
    CheckTailscaleConnection.contract,
    ReadTailscaleSettings.contract,
  ]) {
    const sentences = contract.description.split(/(?<=[.?!])\s+/u);
    expect(sentences[0]).toMatch(/\?$/u);
    expect(sentences.length).toBeLessThanOrEqual(2);
    expect(contract.description).not.toMatch(/`tailscale/u);
    expect(contract.description).not.toContain("Default:");
  }
});

test("lists the devices, their state and the keys that end soon", () => {
  setAnswer("status", {
    out: json(
      statusWith({
        Peer: {
          "nodekey:web": device("web", {
            TailscaleIPs: ["100.64.0.2"],
            KeyExpiry: isoDays(2),
          }),
          "nodekey:nas": device("nas", {
            TailscaleIPs: ["100.64.0.3"],
            OS: "freebsd",
            Online: false,
            LastSeen: "2026-12-20T10:00:00Z",
            KeyExpiry: "2020-01-01T00:00:00Z",
            Expired: true,
          }),
          "nodekey:off": {
            ID: "n-off",
            HostName: "off",
            DNSName: "off.tail.example.ts.net.",
            OS: "",
            LastSeen: "0001-01-01T00:00:00Z",
            Online: false,
            TailscaleIPs: null,
            KeyExpiry: "0001-01-01T00:00:00Z",
          },
        },
      }),
    ),
  });
  const result = run("read-tailscale-devices");
  expect(result).toEqual({
    devices: [
      {
        name: "laptop",
        dnsName: "laptop.tail.example.ts.net",
        addresses: ["100.64.0.1", "fd7a:115c:a1e0::1"],
        system: "linux",
        online: true,
        lastSeen: null,
        keyExpiresAt: isoDays(60),
        keyExpired: false,
        keyExpiringSoon: false,
        thisComputer: true,
      },
      {
        name: "nas",
        dnsName: "nas.tail.example.ts.net",
        addresses: ["100.64.0.3"],
        system: "freebsd",
        online: false,
        lastSeen: "2026-12-20T10:00:00.000Z",
        keyExpiresAt: "2020-01-01T00:00:00.000Z",
        keyExpired: true,
        keyExpiringSoon: true,
        thisComputer: false,
      },
      {
        name: "off",
        dnsName: "off.tail.example.ts.net",
        addresses: [],
        system: "",
        online: false,
        lastSeen: null,
        keyExpiresAt: null,
        keyExpired: false,
        keyExpiringSoon: false,
        thisComputer: false,
      },
      {
        name: "web",
        dnsName: "web.tail.example.ts.net",
        addresses: ["100.64.0.2"],
        system: "linux",
        online: true,
        lastSeen: null,
        keyExpiresAt: isoDays(2),
        keyExpired: false,
        keyExpiringSoon: true,
        thisComputer: false,
      },
    ],
    found: 4,
    more: false,
  });
  expect(
    run("read-tailscale-devices", { expiringWithinDays: 1 }),
  ).toMatchObject({
    devices: [
      {},
      { name: "nas", keyExpiringSoon: true },
      { name: "off", keyExpiringSoon: false },
      { name: "web", keyExpiringSoon: false },
    ],
  });
  expect(run("read-tailscale-devices", { limit: 2 })).toMatchObject({
    devices: [{ name: "laptop" }, { name: "nas" }],
    found: 4,
    more: true,
  });
  expect(log()).toContain("status --json");
});

test("says what to do when Tailscale is missing, stopped or not signed in", () => {
  expect(run("read-tailscale-devices", {}, { PATH: emptyBin })).toMatchObject({
    error: {
      _tag: "TailscaleUnavailable",
      reason: expect.stringContaining("Check that Tailscale is installed"),
    },
  });

  setAnswer("status", {
    out: json(
      statusWith({ BackendState: "NeedsLogin", Self: null, Peer: null }),
    ),
  });
  expect(run("read-tailscale-devices")).toMatchObject({
    error: {
      _tag: "TailscaleUnavailable",
      reason: expect.stringContaining("NeedsLogin"),
    },
  });
  expect(run("read-tailscale-devices")).toMatchObject({
    error: { reason: expect.stringContaining("tailscale up") },
  });

  setAnswer("status", {
    err: "failed to connect to local tailscaled; it doesn't appear to be running\n",
    code: 1,
  });
  expect(run("read-tailscale-devices")).toMatchObject({
    error: {
      _tag: "TailscaleUnavailable",
      reason: expect.stringContaining("doesn't appear to be running"),
    },
  });

  setAnswer("status", { out: "not json\n" });
  expect(run("read-tailscale-devices")).toMatchObject({
    error: {
      _tag: "TailscaleUnavailable",
      reason: expect.stringContaining("cannot read the answer"),
    },
  });
});

test("checks a direct connection and a relay connection", () => {
  setAnswer("ping", {
    out: "pong from web (100.64.0.2) via 192.0.2.10:41641 in 12ms\n",
  });
  expect(run("check-tailscale-connection", { host: "web" })).toEqual({
    reachable: true,
    direct: true,
    relay: null,
    latencyMs: 12,
    replies: 1,
    reason: null,
  });
  expect(log()).toContain("ping -c=3 -timeout=5s -until-direct=false web");

  setAnswer("ping", {
    out: "pong from web (100.64.0.2) via DERP(nyc) in 42ms\npong from web (100.64.0.2) via DERP(nyc) in 1.5s\n",
    err: "direct connection not established\n",
    code: 1,
  });
  expect(
    run("check-tailscale-connection", {
      host: "100.64.0.2",
      pings: 2,
      timeoutSeconds: 2,
    }),
  ).toEqual({
    reachable: true,
    direct: false,
    relay: "DERP(nyc)",
    latencyMs: 1500,
    replies: 2,
    reason: null,
  });
  expect(log()).toContain(
    "ping -c=2 -timeout=2s -until-direct=false 100.64.0.2",
  );

  setAnswer("ping", {
    out: "pong from web (100.64.0.2) via peer-relay(203.0.113.5:40000:vni1) in 30ms\n",
  });
  expect(run("check-tailscale-connection", { host: "web" })).toEqual({
    reachable: true,
    direct: false,
    relay: "peer-relay(203.0.113.5:40000:vni1)",
    latencyMs: 30,
    replies: 1,
    reason: null,
  });

  setAnswer("ping", { out: "100.64.0.2 is local Tailscale IP\n" });
  expect(run("check-tailscale-connection", { host: "100.64.0.2" })).toEqual({
    reachable: true,
    direct: true,
    relay: null,
    latencyMs: 0,
    replies: 0,
    reason: null,
  });
});

test("a device that does not answer is an output, an unknown name is an error", () => {
  setAnswer("ping", {
    out: 'ping "100.64.0.2" timed out\n',
    err: "no reply\n",
    code: 1,
  });
  expect(run("check-tailscale-connection", { host: "web" })).toEqual({
    reachable: false,
    direct: false,
    relay: null,
    latencyMs: null,
    replies: 0,
    reason: 'no reply\n\nping "100.64.0.2" timed out',
  });

  setAnswer("ping", {
    err: "peer's node key has expired\n",
    code: 1,
  });
  expect(run("check-tailscale-connection", { host: "web" })).toEqual({
    reachable: false,
    direct: false,
    relay: null,
    latencyMs: null,
    replies: 0,
    reason: "peer's node key has expired",
  });

  setAnswer("ping", {
    err: "no matching peer\n",
    code: 1,
  });
  expect(
    run("check-tailscale-connection", { host: "100.64.0.99" }),
  ).toMatchObject({
    error: {
      _tag: "TailscaleDeviceNotFound",
      host: "100.64.0.99",
      reason: "no matching peer",
    },
  });

  setAnswer("ping", {
    err: 'error looking up IP of "gone": lookup gone: no such host\n',
    code: 1,
  });
  expect(run("check-tailscale-connection", { host: "gone" })).toMatchObject({
    error: {
      _tag: "TailscaleDeviceNotFound",
      host: "gone",
      reason: expect.stringContaining("no such host"),
    },
  });

  setAnswer("ping", {
    err: 'Tailscale is stopped.\nRun "tailscale up" to start it.\n',
    code: 1,
  });
  expect(run("check-tailscale-connection", { host: "web" })).toMatchObject({
    error: {
      _tag: "TailscaleUnavailable",
      reason: expect.stringContaining("Tailscale is stopped"),
    },
  });
});

test("reads the exit node, routes, DNS and Health warnings", () => {
  const warning =
    "Some peers are advertising routes but --accept-routes is false";
  setAnswer("status", {
    out: json(
      statusWith({
        Health: [warning],
        Self: {
          ...device("laptop", {
            ID: "n-laptop",
            TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::1"],
            KeyExpiry: isoDays(60),
          }),
          PrimaryRoutes: ["192.0.2.0/24", "0.0.0.0/0"],
        },
        ExitNodeStatus: {
          ID: "n-exit",
          Online: true,
          TailscaleIPs: ["100.64.0.9/32"],
        },
        Peer: {
          "nodekey:exit": device("exit", {
            ID: "n-exit",
            TailscaleIPs: ["100.64.0.9"],
          }),
        },
      }),
    ),
  });
  setAnswer("dns", {
    out: json({
      TailscaleDNS: true,
      CurrentTailnet: {
        MagicDNSEnabled: true,
        MagicDNSSuffix: "tail.example.ts.net",
        SelfDNSName: "laptop.tail.example.ts.net.",
      },
      SearchDomains: ["tail.example.ts.net"],
      SplitDNSRoutes: { "corp.example": [{ Addr: "192.0.2.53" }] },
      SystemDNSError: "",
      CertDomains: ["laptop.tail.example.ts.net"],
    }),
  });
  expect(run("read-tailscale-settings")).toEqual({
    exitNode: { name: "exit", online: true },
    routes: ["192.0.2.0/24", "0.0.0.0/0"],
    dns: {
      magicDnsEnabled: true,
      magicDnsSuffix: "tail.example.ts.net",
      tailscaleDns: true,
      searchDomains: ["tail.example.ts.net"],
      splitDns: { "corp.example": ["192.0.2.53"] },
      systemError: null,
    },
    warnings: [warning],
  });
  expect(log()).toContain("dns status --json");
  expect(log().join("\n")).not.toContain("debug prefs");
});

test("reads optional settings that are absent, and reports a DNS error", () => {
  setAnswer("status", {
    out: json(
      statusWith({
        ExitNodeStatus: undefined,
        CurrentTailnet: {
          MagicDNSEnabled: false,
          MagicDNSSuffix: "tail.example.ts.net",
        },
      }),
    ),
  });
  setAnswer("dns", {
    out: json({
      TailscaleDNS: false,
      CurrentTailnet: null,
      SearchDomains: null,
      SplitDNSRoutes: null,
      SystemDNSError: "open /etc/resolv.conf: permission denied",
    }),
  });
  expect(run("read-tailscale-settings")).toEqual({
    exitNode: null,
    routes: [],
    dns: {
      magicDnsEnabled: false,
      magicDnsSuffix: "tail.example.ts.net",
      tailscaleDns: false,
      searchDomains: [],
      splitDns: {},
      systemError: "open /etc/resolv.conf: permission denied",
    },
    warnings: [],
  });
});

test("settings say what to do when Tailscale is stopped or a command fails", () => {
  setAnswer("status", {
    out: json(statusWith({ BackendState: "Stopped" })),
  });
  expect(run("read-tailscale-settings")).toMatchObject({
    error: {
      _tag: "TailscaleUnavailable",
      reason: expect.stringContaining("Stopped"),
    },
  });

  setAnswer("status", { out: json(statusWith()) });
  setAnswer("dns", { err: "unknown command: dns\n", code: 1 });
  expect(run("read-tailscale-settings")).toMatchObject({
    error: {
      _tag: "TailscaleUnavailable",
      reason: expect.stringContaining("unknown command: dns"),
    },
  });
});
