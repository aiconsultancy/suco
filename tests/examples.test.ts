import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const EXAMPLES = join(ROOT, "examples");

/** It keeps the issues in a file, and never calls GitHub. */
const FALSE_GH = `#!/bin/sh
issues="$HOME/issues"
touch "$issues"
case "$1 $2" in
"issue list")
  awk -v at="https://github.com/acme/shop/issues/" 'BEGIN { printf "[" }
    { printf "%s{\\"number\\":%d,\\"title\\":\\"%s\\",\\"url\\":\\"%s%d\\"}", (NR > 1 ? "," : ""), NR, $0, at, NR }
    END { print "]" }' "$issues" ;;
"api repos/acme/shop/issues")
  for argument in "$@"; do
    case "$argument" in --raw-field=title=*) echo "\${argument#*title=}" >>"$issues" ;; esac
  done
  number=$(($(wc -l <"$issues")))
  echo "{\\"number\\":$number,\\"html_url\\":\\"https://github.com/acme/shop/issues/$number\\"}" ;;
*) exit 1 ;;
esac
`;

/** A DNS server that has only the addresses of one website. They are in another order than in the file. */
const startDns = async () => {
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
const startWebsite = (home: string, days: number) => {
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

test("each command in the README of the examples gives the result there", async () => {
  const home = mkdtempSync(join(tmpdir(), "suco-examples-"));
  const project = join(home, "project");
  const good = startWebsite(home, 60);
  const soon = startWebsite(home, 5);
  const unknown = startWebsite(home, 90);
  const { dns, socket, server } = await startDns();
  const trusted = join(home, "trusted.pem");
  writeFileSync(
    trusted,
    [good, soon].map(({ cert }) => readFileSync(cert, "utf8")).join(""),
  );
  const sh = async (command: string) => {
    const child = Bun.spawn(["sh", "-c", command], {
      cwd: project,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        PATH: `${home}:${process.env["PATH"] ?? ""}`,
        HOME: home,
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_STATE_HOME: join(home, "state"),
        SUCO_DATA: join(home, "data"),
        NODE_EXTRA_CA_CERTS: trusted,
      },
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
  try {
    cpSync(EXAMPLES, project, { recursive: true });
    const suco = join(home, "suco");
    writeFileSync(
      suco,
      `#!/bin/sh\nexec "${ROOT}/packages/cli/src/main.ts" "$@"\n`,
    );
    chmodSync(suco, 0o755);
    writeFileSync(join(home, "gh"), FALSE_GH, { mode: 0o755 });
    // Without this, it would ask the DNS server of this computer.
    const checkDns = join(project, ".agents/abilities/check-dns/workflow.yaml");
    const withServer = readFileSync(checkDns, "utf8").replace(
      "types: { $from: wanted.types }",
      `types: { $from: wanted.types }\n          server: "${server}"`,
    );
    expect(withServer).toContain(server);
    writeFileSync(checkDns, withServer);
    writeFileSync(
      join(project, ".env"),
      "SHOP_URL=a\nexport DATABASE_URL=b\n# MAIL_KEY=c\n",
    );
    await sh(`git init -q -b main && git config user.name a && git config user.email a@a.invalid
      suco add network
      suco add network --project && suco add github --project
      git add . && git commit -qm "The shop" && git tag v1.0.0
      git commit -q --allow-empty -m "feat: send mail"
      git commit -q --allow-empty -m "fix: send mail once"
      suco trust check-deploy && suco trust free-disk-space && suco trust check-servers
      suco trust check-sites check-dns report-broken-sites
      echo nested > .git/info/exclude
      for name in old-idea half-done hidden outer locked new-idea; do
        git worktree add -q -b $name ../$name
      done
      git worktree add -q -b inner ../outer/nested/inner
      git worktree add -q --detach ../no-branch
      git worktree add -q --no-checkout -b empty ../empty
      echo a > ../half-done/a
      git -C ../hidden update-index --skip-worktree README.md
      echo a > ../hidden/README.md
      git worktree lock ../locked
      cd .git/worktrees
      touch -t 202001010000 old-idea/index half-done/index hidden/index outer/index \\
        locked/index no-branch/index
      git config status.showUntrackedFiles no`);

    const text = await Bun.file(join(EXAMPLES, "README.md")).text();
    const examples = [
      ...text.matchAll(/```sh\n(.*?)```\n\n```json\n(.*?)```/gsu),
    ];
    expect(examples).toHaveLength(text.split("```sh\n").length - 1);
    const enough = `suco run free-disk-space --input '{"belowPercent":1,"days":30}'`;
    expect(JSON.parse(await sh(enough))).toMatchObject({ removed: [] });
    for (const [, command = "", result = ""] of examples) {
      // The disk here is not full, and it has other folders.
      // The websites are on this computer, but nobody has the name `shop.invalid`.
      const run = command
        .replace(/(?<=>= |"belowPercent":)10\b/u, "100")
        .replaceAll(/https:\/\/(?!shop\.invalid)/gu, good.url)
        .replace('"types":["A"]', `"types":["A"],"server":"${server}"`);
      const text = (await sh(run)).replaceAll(good.url, "https://");
      expect({ command, result: JSON.parse(text) }).toEqual({
        command,
        result: JSON.parse(result, (key, value: unknown): unknown => {
          if (
            ["freePercent", "durationMs", "certificateDaysLeft"].includes(key)
          ) {
            return expect.any(Number);
          }
          if (key === "day") {
            return expect.stringMatching(/^\d{4}-\d\d-\d\d$/u);
          }
          return key === "folder"
            ? expect.stringMatching(/[\\/]old-idea$/u)
            : value;
        }),
      });
    }
    expect(await sh("ls ..")).not.toContain("old-idea");
    expect(await sh("git branch --list old-idea")).toContain("old-idea");

    const run = async (name: string, input: object = {}): Promise<unknown> =>
      JSON.parse(
        await sh(`suco run ${name} --input '${JSON.stringify(input)}'`),
      );
    // Each kind of problem has its reason.
    const sites = [
      `${good.url}gone`,
      soon.url,
      unknown.url,
      "http://127.0.0.1:9/",
    ];
    expect(await run("check-sites", { sites })).toMatchObject({
      sites: [
        { status: 404, problem: "The status is 404" },
        { status: 200, problem: "The certificate ends in less than 14 days" },
        { status: 200, problem: "DEPTH_ZERO_SELF_SIGNED_CERT" },
        { status: null, problem: expect.stringContaining("connect") },
      ],
    });
    // An agent sees that this one is no check.
    expect(JSON.parse(await sh("suco show report-broken-sites"))).toMatchObject(
      {
        effect: "writes",
      },
    );
    // A password or a key in an address does not go into an issue.
    for (const secret of ["ada:hunter2@shop.invalid/", "shop.invalid/?key=1"]) {
      const refused = await sh(
        `suco run report-broken-sites --input '{"repository":"acme/shop","sites":["https://${secret}"]}' 2>&1 || true`,
      );
      expect(refused).toContain("InvalidAbilityInput");
    }
    expect(readFileSync(join(home, "issues"), "utf8")).toBe(
      "https://shop.invalid/ has a problem\n",
    );

    // The file of the README has only this address, and the DNS gives another one.
    const [, changed = ""] =
      /```json\n(\{\n {2}"changed".*?)```/su.exec(text) ?? [];
    const small = {
      domain: "aiconsultancy.github.io",
      types: ["A"],
      records: [{ type: "A", values: ["185.199.108.153"], more: false }],
    };
    writeFileSync(
      join(project, "config/dns.yaml"),
      JSON.stringify({ domains: [small] }),
    );
    dns.A = ["192.0.2.1"];
    expect(await run("check-dns")).toEqual(JSON.parse(changed));
    // No answer is not the same as no address.
    dns.failed = true;
    expect(await run("check-dns")).toMatchObject({
      changed: [{ found: [{ values: null, problem: expect.any(String) }] }],
    });

    // It never gives the repository itself, `main`, or the worktree that it runs in.
    await sh(`git switch -qc old-branch && git worktree add -q ../main main
      git -C ../no-branch switch -qc here
      cd .git && touch -t 202001010000 index worktrees/main/index worktrees/no-branch/index`);
    const find = `suco run find-old-worktrees --input '{"days":30}'`;
    expect(JSON.parse(await sh(`cd ../no-branch && ${find}`))).toEqual({
      worktrees: [],
    });
  } finally {
    socket.close();
    await Promise.all(
      [good, soon, unknown].map(({ website }) => website.stop(true)),
    );
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
