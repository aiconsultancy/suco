import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const EXAMPLES = join(ROOT, "examples");
export const README = readFileSync(join(EXAMPLES, "README.md"), "utf8");
/** This part has a test of its own, so that both can run at the same time. */
export const [NEWS = ""] =
  /^## Tell people what is new.*?(?=^## )/msu.exec(README) ?? [];

/** Each command in a part of the README, and the result that is below it. */
export const examplesIn = (text: string) => {
  const examples = [
    ...text.matchAll(/```sh\n(.*?)```\n\n```json\n(.*?)```/gsu),
  ];
  if (
    examples.length === 0 ||
    examples.length !== text.split("```sh\n").length - 1
  ) {
    throw new Error("Each command in the README needs a result");
  }
  return examples.map(([, command = "", result = ""]) => ({ command, result }));
};

/** A copy of the examples, for a user who has nothing else. */
export const startProject = () => {
  const home = mkdtempSync(join(tmpdir(), "suco-examples-"));
  const project = join(home, "project");
  cpSync(EXAMPLES, project, { recursive: true });
  const program = (name: string, text: string) => {
    writeFileSync(join(home, name), text, { mode: 0o755 });
  };
  program("suco", `#!/bin/sh\nexec "${ROOT}/packages/cli/src/main.ts" "$@"\n`);
  program("gh", FALSE_GH);
  const variables: Record<string, string> = {
    PATH: `${home}:${process.env["PATH"] ?? ""}`,
    HOME: home,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_STATE_HOME: join(home, "state"),
    SUCO_DATA: join(home, "data"),
  };
  const sh = async (command: string) => {
    const child = Bun.spawn(["sh", "-c", command], {
      cwd: project,
      stdout: "pipe",
      stderr: "pipe",
      env: variables,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(`${command}\n${stderr}`);
    }
    return stdout;
  };
  const run = async (name: string, input: object = {}): Promise<unknown> =>
    JSON.parse(await sh(`suco run ${name} --input '${JSON.stringify(input)}'`));
  const remove = () => {
    rmSync(home, { recursive: true, force: true });
  };
  return { home, project, program, sh, run, variables, remove };
};

/** It keeps the issues in a file, and never calls GitHub. */
const FALSE_GH = `#!/bin/sh
issues="$HOME/issues"
touch "$issues"
case "$1 $2" in
"issue list")
  case "$*" in *--state=all*) all=1 ;; *--state=open*) all=0 ;; *) exit 1 ;; esac
  awk -v all="$all" -v at="https://github.com/acme/shop/issues/" 'BEGIN { printf "[" }
    sub(/^closed: /, "") && !all { next }
    { printf "%s{\\"number\\":%d,\\"title\\":\\"%s\\",\\"url\\":\\"%s%d\\"}", (shown++ ? "," : ""), NR, $0, at, NR }
    END { print "]" }' "$issues" ;;
"api repos/acme/shop/issues")
  case "$*" in *acme/8*) [ ! -f "$HOME/refuse" ] || { echo 'busy (HTTP 429)' >&2; exit 1; } ;; esac
  for argument in "$@"; do
    case "$argument" in
      --raw-field=title=*) echo "\${argument#*title=}" >>"$issues" ;;
      --raw-field=body=*) echo "\${argument#*body=}" >>"$HOME/bodies" ;;
    esac
  done
  number=$(($(wc -l <"$issues")))
  echo "{\\"number\\":$number,\\"html_url\\":\\"https://github.com/acme/shop/issues/$number\\"}" ;;
*) exit 1 ;;
esac
`;

/** A DNS server that has only the addresses of one website. They are in another order than in the file. */
export const startDns = async () => {
  const dns = {
    failed: false,
    A: [
      "185.199.111.153",
      "185.199.108.153",
      "185.199.110.153",
      "185.199.109.153",
    ],
  };
  const hex = (address: string) =>
    Buffer.from(address.split(".").map(Number)).toString("hex");
  const socket = createSocket("udp4");
  socket.on("message", (question, { address, port }) => {
    // The type is after the name, which ends with a zero.
    const end = question.indexOf(0, 12) + 5;
    const type = question.readUInt16BE(end - 4);
    const values: Readonly<Record<number, ReadonlyArray<string>>> = {
      1: dns.A.map(hex),
      28: [3, 1, 0, 2].map((n) => `260650c0800${n}${"0".repeat(17)}153`),
    };
    const isKnown = question.includes("aiconsultancy") && !dns.failed;
    const answers = isKnown ? (values[type] ?? []) : [];
    const head = Buffer.from(question.subarray(0, end));
    head.writeUInt16BE(dns.failed ? 0x8182 : 0x8180, 2);
    head.writeUInt16BE(answers.length, 6);
    head.writeUInt32BE(0, 8);
    const records = answers.map((data) => {
      const length = (data.length / 2).toString(16).padStart(4, "0");
      return `c00c${question.toString("hex", end - 4, end)}0000003c${length}${data}`;
    });
    socket.send(
      Buffer.concat([head, Buffer.from(records.join(""), "hex")]),
      port,
      address,
    );
  });
  const { promise, resolve } = Promise.withResolvers<AddressInfo>();
  socket.bind(0, "127.0.0.1", () => {
    resolve(socket.address());
  });
  const { port } = await promise;
  return { dns, socket, server: `127.0.0.1:${port}` };
};

/** An HTTPS server for `localhost` with a certificate that is good for so many days. */
export const startWebsite = (home: string, days: number) => {
  const [key, cert] = [join(home, `${days}.key`), join(home, `${days}.pem`)];
  execFileSync(
    "openssl",
    `req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj /CN=localhost -addext subjectAltName=DNS:localhost -days ${days} -keyout ${key} -out ${cert}`.split(
      " ",
    ),
    { stdio: "ignore" },
  );
  const website = Bun.serve({
    port: 0,
    tls: { key: Bun.file(key), cert: Bun.file(cert) },
    fetch: ({ url }) =>
      new Response("", { status: url.endsWith("/gone") ? 404 : 200 }),
  });
  return { website, cert, url: `https://localhost:${website.port}/` };
};

const list = (...items: ReadonlyArray<unknown>) =>
  JSON.stringify({ metadata: {}, items });
const notReady = (type: string, reason: string) => ({
  conditions: [{ type, status: "False", reason }],
});
/** A cluster with one Pod that crashes. Without the file `cluster`, nobody can reach it. */
export const FALSE_KUBECTL = `#!/bin/sh
[ -f "$HOME/cluster" ] || { echo "Unable to connect to the server" >&2; exit 1; }
case "$*" in
"--context=prod --namespace=shop get --raw=/api/v1/namespaces/shop/pods?limit=40")
  echo '${list(
    {
      metadata: { name: "api-7d9f" },
      status: {
        phase: "Running",
        ...notReady("Ready", "ContainersNotReady"),
        containerStatuses: [
          {
            restartCount: 12,
            state: { waiting: { reason: "CrashLoopBackOff" } },
          },
        ],
      },
    },
    { metadata: { name: "job-1" }, status: { phase: "Succeeded" } },
  )}' ;;
*/deployments*)
  echo '${list({
    metadata: { name: "api" },
    spec: { replicas: 1 },
    status: {
      replicas: 1,
      updatedReplicas: 1,
      unavailableReplicas: 1,
      ...notReady("Available", "MinimumReplicasUnavailable"),
    },
  })}' ;;
*) echo '${list()}' ;;
esac
`;

export const alertOf = (
  state: string,
  labels: Readonly<Record<string, string>>,
  annotations: Readonly<Record<string, string>> = {},
) => ({
  name: labels["alertname"] ?? "",
  type: "alerting",
  health: "ok",
  alerts: [
    {
      state,
      labels,
      annotations,
      activeAt: new Date().toISOString(),
    },
  ],
});
const CRASHING = alertOf(
  "firing",
  {
    alertname: "KubePodCrashLooping",
    namespace: "shop",
    severity: "critical",
  },
  { summary: "API keeps restarting", description: "Longer description" },
);
const DOWN = alertOf(
  "firing",
  {
    alertname: "HostDown",
    instance: "db:9100",
    severity: "critical",
  },
  { description: "db:9100 is down" },
);
const SOON = alertOf("pending", { alertname: "DiskFull", namespace: "shop" });
export const ERROR = {
  id: "1341191803",
  shortId: "SHOP-12",
  project: { slug: "shop" },
  title: "TypeError: price is undefined",
  culprit: "charge in checkout",
  permalink: "https://acme.sentry.io/issues/1341191803/",
  status: "unresolved",
};

/** Prometheus, ntfy and Sentry on one address, as their documentation says. */
export const startServices = () => {
  const world: {
    alerts: ReadonlyArray<typeof DOWN>;
    errors: ReadonlyArray<typeof ERROR>;
    asked: Array<string | null>;
    messages: Array<unknown>;
    isBusy: boolean;
    next: ReadonlyArray<typeof ERROR>;
  } = {
    alerts: [CRASHING, DOWN, SOON],
    errors: [ERROR, { ...ERROR, id: "7", status: "resolved" }],
    asked: [],
    messages: [],
    isBusy: false,
    next: [],
  };
  const success = (data: object) => Response.json({ status: "success", data });
  const services = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const { pathname, searchParams } = new URL(request.url);
      switch (pathname) {
        case "/api/v1/targets":
          return success({ activeTargets: [] });
        case "/api/v1/rules":
          return success({ groups: [{ rules: world.alerts }] });
        case "/api/0/organizations/acme/issues/":
          world.asked.push(searchParams.get("query"));
          if (searchParams.get("cursor") === "0:20:0") {
            return Response.json(world.next);
          }
          return Response.json(world.errors, {
            headers: world.next.length
              ? {
                  link: '<https://example.invalid/>; rel="next"; results="true"; cursor="0:20:0"',
                }
              : {},
          });
        default: {
          if (
            request.headers.get("authorization") !== "Bearer fake-private-token"
          ) {
            return new Response("denied", { status: 403 });
          }
          if (world.isBusy) {
            return new Response("busy", { status: 429 });
          }
          world.messages.push(await request.json());
          return Response.json({ id: "xE73Iyuabi" });
        }
      }
    },
  });
  return { world, services, CRASHING, DOWN };
};
