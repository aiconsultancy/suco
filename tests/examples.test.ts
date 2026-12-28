import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  NEWS,
  README,
  examplesIn,
  startDns,
  startProject,
  startWebsite,
} from "./fixtures/examples.ts";
import { here } from "./fixtures/run.ts";

/** The command in this process, as the project runs it, and with its error as the command gives it. */
const abilityIn =
  (project: string, variables: Readonly<Record<string, string>>) =>
  async (name: string, input: object = {}): Promise<unknown> => {
    const { exitCode, stdout, stderr } = await here(
      ["run", name, "--input", JSON.stringify(input)],
      { folder: project, env: variables },
    );
    if (exitCode !== 0) {
      throw new Error(stderr);
    }
    return JSON.parse(stdout);
  };

test("the status page shows only selected checks, newest first", async () => {
  const { project, sh, variables, remove } = startProject();
  const run = abilityIn(project, variables);
  const statuses: number[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null, { status: statuses.shift() ?? 200 }),
  });
  try {
    await sh(
      "suco add network --project && suco trust check-sites write-status-page",
    );
    const url = `${server.url}shop`;
    await expect(
      run("write-status-page", { sites: [{ name: "<script>", url }] }),
    ).rejects.toThrow("InvalidAbilityInput");
    await run("check-sites", {
      sites: [url, url, url, url, `${server.url}private`],
    });
    statuses.push(200, 503);
    await run("check-sites", { sites: [url, url] });
    await run("write-status-page", {
      sites: [
        { name: "Shop", url },
        { name: "Help", url: `${server.url}help` },
      ],
    });
    const page = readFileSync(join(project, "status.html"), "utf8");
    const observations = page.match(/OK|Problem/gu) ?? [];
    expect(observations.slice(0, 2).sort()).toEqual(["OK", "Problem"]);
    expect(observations.slice(2)).toEqual(["OK", "OK", "OK"]);
    expect(page).toMatch(/Shop.*Help.*No checks/su);
    expect(page.match(/\d{4}-\d\d-\d\dT/gu)).toHaveLength(5);
    expect(page).not.toMatch(/127\.0\.0\.1|private|The status is/iu);
  } finally {
    await server.stop(true);
    remove();
  }
});

test("each command in the README of the examples gives the result there", async () => {
  const { home, project, sh, run, variables, remove } = startProject();
  const good = startWebsite(home, 60);
  const soon = startWebsite(home, 5);
  const unknown = startWebsite(home, 90);
  const { dns, socket, server } = await startDns();
  const trusted = join(home, "trusted.pem");
  writeFileSync(
    trusted,
    [good, soon].map(({ cert }) => readFileSync(cert, "utf8")).join(""),
  );
  variables["NODE_EXTRA_CA_CERTS"] = trusted;
  try {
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
      suco add network --project && suco add github --project
      git add . && git commit -qm "The shop" && git tag v1.0.0
      git commit -q --allow-empty -m "feat: send mail"
      git commit -q --allow-empty -m "fix: send mail once"
      suco trust check-deploy && suco trust free-disk-space && suco trust check-servers
      suco trust check-sites check-dns report-broken-sites write-status-page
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

    const examples = examplesIn(README.replace(NEWS, ""));
    const enough = `suco run free-disk-space --input '{"belowPercent":1,"days":30}'`;
    expect(JSON.parse(await sh(enough))).toMatchObject({ removed: [] });
    for (const { command, result } of examples) {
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
      /```json\n(\{\n {2}"changed".*?)```/su.exec(README) ?? [];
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
    remove();
  }
}, 60_000);
