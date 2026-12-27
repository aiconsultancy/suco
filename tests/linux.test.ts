import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

// Each test starts Suco some times, and a busy computer needs more than the usual 5 seconds for that.
setDefaultTimeout(60_000);

const ROOT = mkdtempSync(join(tmpdir(), "suco-linux-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const manager = String.raw`#!${process.execPath}
import { appendFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
const prog = basename(process.argv[1]);
const args = process.argv.slice(2);
const has = (arg) => args.includes(arg);
const mode = process.env.FAKE_MODE;
const file = (name) => process.env.HOME + '/' + name;
const is = (name) => existsSync(file(name));
const give = (...lines) => { console.log(lines.join('\n')); process.exit(); };
const write = (name) => writeFileSync(file(name),'');
const fail = (text = 'unexpected: ' + prog + ' ' + args.join(' '), code = 1) => { console.error(text); process.exit(code); };
appendFileSync(file('calls'), prog + ' ' + args.join(' ') + '\n');
switch (prog) {
  case 'apt': {
    const line = 'openssl/stable-security 3.1 amd64 [upgradable from: 3.0]';
    give('Listing...', ...(mode === 'many' ? Array(102).fill(line) : [line, 'rsync/stable 1.1 amd64 [upgradable from: 1.0]'])); break;
  }
  case 'apt-get':
    if (!has('-y') || !has('--no-remove') || !has('DPkg::Lock::Timeout=60') || !has('Dpkg::Options::=--force-confold')) fail();
    if (process.env.DEBIAN_FRONTEND !== 'noninteractive' || process.env.NEEDRESTART_MODE !== 'l') fail();
    if (has('update')) process.exit();
    if (has('-s')) give('Inst openssl [3.0] (3.1 Debian:13/stable, Debian-Security:13/stable-security [amd64])',
      'Inst rsync [1.0] (1.1-security1 Debian:13/stable [amd64])', 'Conf openssl (3.1 Debian-Security:13/stable-security [amd64])');
    if (mode === 'apt-lock') fail('E: Could not get lock /var/lib/dpkg/lock-frontend', 100);
    if (mode === 'apt-killed') process.exit(137);
    if (has('upgrade') && has('--with-new-pkgs')) { write('openssl'); process.exit(); }
    if (has('install') && has('--only-upgrade') && has('openssl') && !has('rsync')) {
      write('openssl'); if (mode === 'partial') fail('E: Sub-process returned an error code', 100); process.exit();
    }
    if (!has('install') || !has('tree')) fail();
    ['tree', 'g++'].filter(has).forEach(write); process.exit(); break;
  case 'apt-cache':
    if (has('--')) {
      const pkg = args.at(-1);
      if (['tree', 'g++', 'old'].includes(pkg)) give(pkg + ':', '  Installed: (none)', '  Candidate: ' + ({tree:'2.1', 'g++':'14.2', old:'(none)'})[pkg]);
      process.exit();
    }
    if (mode === 'policy-killed') process.exit(137);
    give(' release v=13,o=Debian,a=stable,n=trixie,c=main',
      ...(mode === 'no-security' ? [] : [' release v=13,o=Debian,a=stable-security,n=trixie-security,l=Debian-Security,c=main'])); break;
  case 'dpkg-query': {
    const all = [['openssl', is('openssl') ? '3.1' : '3.0'], ['rsync', '1.0'], ['zlib1g', '1.3.1'],
      ...(is('tree') ? [['tree', '2.1']] : []), ...(is('g++') ? [['g++', '14.2']] : [])];
    if (!has('--')) give(...all.map(([name, version]) => 'installed ' + name + ':amd64 ' + version), 'installed zlib1g:i386 1.3.1', 'config-files old:amd64 1');
    if (all.some(([name]) => name === args.at(-1))) give('installed', 'installed');
    fail('dpkg-query: no packages found'); break;
  }
  case 'dnf':
    if (!has('--setopt=*.skip_if_unavailable=False')) fail();
    if (has('makecache')) { if (mode === 'dnf-error') fail('Failed to download metadata'); process.exit(); }
    if (has('check-update')) {
      if (mode === 'check-killed') process.exit(137);
      console.log(['Upgrades', 'openssl.x86_64    1:3.1-1.fc43    updates', ...(has('--security') ? [] : ['rsync.x86_64     1.1-1.fc43   updates']),
        ...(mode === 'dnf-malformed' ? ['another-format'] : []), 'Obsoleting Packages', 'new.x86_64  1-1  updates', '    old.x86_64  1-1  @System'].join('\n'));
      process.exit(100);
    }
    if (has('needs-restarting')) process.exit(has('--help') ? 0 : 1);
    if (has('upgrade') && has('--security')) { write('openssl'); process.exit(); }
    if (has('repoquery') && has('gcc-c++')) give('gcc-c++');
    if (has('install') && has('gcc-c++')) { write('gcc-c++'); process.exit(); }
    fail(); break;
  case 'rpm':
    if (has('-q')) { if (is(args.at(-1))) give(args.at(-1)); console.log('package is not installed'); process.exit(1); }
    give('installed openssl.x86_64 1:' + (is('openssl') ? '3.1-1.fc43' : '3.0-1.fc43'),
      'installed kernel-core.x86_64 0:6.1-1.fc43', 'installed kernel-core.x86_64 0:6.2-1.fc43',
      ...(is('openssl') ? ['installed kernel-core.x86_64 0:6.3-1.fc43'] : []),
      ...(is('gcc-c++') ? ['installed gcc-c++.x86_64 0:16-1.fc43'] : [])); break;
  case 'apk':
    if (has('version') && has('--no-network')) give('Installed:         Available:', 'busybox-extras-1.37.0-r0 < 1.37.0-r2', 'test-10-1.2_rc1-r0 < 1.3_rc1-r1');
    if (has('list')) { if (mode === 'apk-list-killed') process.exit(137); give('busybox-extras 1.37.0-r' + (is('upgraded') ? 2 : 0), ...(is('tree') ? ['tree 2.1-r0'] : [])); }
    if (has('info')) process.exit(is(args.at(-1)) ? 0 : 1);
    if (has('update')) process.exit();
    if (has('upgrade')) { write('upgraded'); process.exit(); }
    if (has('search')) give('tree');
    if (has('add') && has('tree')) { write('tree'); process.exit(); }
    fail(); break;
  case 'systemctl': {
    const property = args.find((arg) => arg.startsWith('--property='))?.slice(11);
    if (mode === 'id-killed' && property === 'Id') { console.log('demo.service'); process.exit(137); }
    const state = is('enabled') ? 'enabled' : mode === 'runtime' ? 'enabled-runtime' : 'disabled';
    if (has('show')) give({ Id: mode === 'alias' ? 'real.service' : 'demo.service', LoadState: 'loaded',
      ActiveState: is('active') ? 'active' : 'inactive', UnitFileState: ['static','indirect','generated'].includes(mode) ? mode : state,
      ...(mode === 'masked' ? {LoadState:'masked', UnitFileState:'masked'} : {}) }[property]);
    if (has('list-units')) give(...Array.from({length:6}, (_,i) => 'demo'+i+'.service loaded failed failed Demo unit'));
    if (has('enable')) write('enabled');
    if (has('disable')) unlinkSync(file('enabled'));
    if (has('start')) { if (mode === 'start-error') fail('Job for demo.service failed'); write('active'); }
    if (has('stop')) unlinkSync(file('active'));
    process.exit(); break;
  }
  case 'journalctl':
    if (has('demo1.service')) fail('No journal files were opened due to insufficient permissions.');
    if (has('demo2.service')) give('X'.repeat(50000));
    if (mode === 'keys') {
      const key = ['-----BEGIN PRIVATE ' + 'KEY-----', ...Array(50).fill('n0body'), '-----END PRIVATE ' + 'KEY-----'];
      give(...[key, key, key, Array(10).fill('refused')].flat().slice(-args[args.indexOf('-n') + 1]));
    }
    if (has('demo0.service')) give(...Array.from({length:21}, (_,i) => i === 0 ? 'discarded' : 'journal line '+i));
    if (has('demo4.service')) process.exit(137);
    if (has('demo3.service')) give('PASSWORD=' + 'n0body'.repeat(5000), ...Array(4).fill('TOKEN=' + 'n0body'.repeat(800)), '10.0.0.5: refused');
    give('journal line'); break;
  default: fail();
}
`;

const ADDED_LINUX = join(ROOT, "added");
beforeAll(() => {
  mkdirSync(ADDED_LINUX);
  addFor(ADDED_LINUX, "linux");
});

const setup = (pm: "apt" | "apk" | "dnf", mode = "") => {
  const home = mkdtempSync(join(ROOT, "home-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  cpSync(join(ADDED_LINUX, ".agents"), join(home, ".agents"), {
    recursive: true,
  });
  const fake = (file: string, script: string) =>
    writeFileSync(join(bin, file), script, { mode: 0o700 });
  for (const file of [
    "sh",
    "cat",
    "head",
    "mktemp",
    "rm",
    "sed",
    "tail",
    "uniq",
  ]) {
    const path = Bun.which(file);
    if (path === null) {
      throw new Error(`Missing ${file}`);
    }
    symlinkSync(path, join(bin, file));
  }
  const grep = Bun.which("grep");
  if (grep === null) {
    throw new Error("Missing grep");
  }
  fake(
    "grep",
    `#!/bin/sh
if [ '${mode}' = no-os-release ] && [ "$3" = /etc/os-release ]; then
  echo 'grep: /etc/os-release: No such file or directory' >&2
  exit 2
fi
exec '${grep}' "$@"
`,
  );
  const programs = {
    apt: ["apt", "apt-get", "apt-cache", "dpkg-query"],
    dnf: ["dnf", "rpm"],
    apk: ["apk"],
  };
  for (const file of programs[pm]) {
    fake(file, manager);
  }
  fake("systemctl", manager);
  fake("journalctl", manager);
  fake("id", `#!/bin/sh\necho ${mode === "no-root" ? "1000" : "0"}\n`);
  // With %Y, APT would give the time of the repository.
  fake(
    "stat",
    `#!/bin/sh\ncase "${mode} $2 $3" in\n  no-index*) exit 1;;\n  *"%Z /var/lib/apt"* | *"%Y /etc/apk"*) printf '800\\n700\\n';;\n  *) exit 1;;\nesac\n`,
  );
  fake("date", "#!/bin/sh\necho 1000\n");
  fake("sudo", '#!/bin/sh\n[ "$1" = -n ] || exit 1\nshift\nexec "$@"\n');
  fake(
    "ssh",
    `#!/bin/sh
while [ "$1" != -- ]; do shift; done
shift
[ "$1" != offline ] || exit 255
if [ "$1" != capture ]; then exec sh -c "$2"; fi
status=0
sh -c "$2" >"$HOME/ssh-out" 2>"$HOME/ssh-err" || status=$?
cat "$HOME/ssh-out"
cat "$HOME/ssh-err" >&2
exit "$status"
`,
  );
  const run = async (name: string, input: object = {}, suco = here) => {
    const env = { PATH: bin, FAKE_MODE: mode };
    const { output, text } = await runAbility(
      name,
      input,
      { folder: home, env },
      suco,
    );
    return {
      output,
      text,
      sshBytes: statSync(join(home, "ssh-out"), { throwIfNoEntry: false })
        ?.size,
      sshStderr: existsSync(join(home, "ssh-err"))
        ? readFileSync(join(home, "ssh-err"), "utf8")
        : undefined,
    };
  };
  const calls = () =>
    existsSync(join(home, "calls"))
      ? readFileSync(join(home, "calls"), "utf8")
      : "";
  return { run, calls };
};

test("lists apt updates without a change, and separates an offline host", async () => {
  const { run, calls } = setup("apt");
  const input = {
    sudo: true,
    hosts: [
      { name: "lab", address: "lab" },
      { name: "shed", address: "offline" },
    ],
  };
  const { output } = await run("read-linux-updates", input, asProgram);
  expect(output).toMatchObject({
    hosts: [
      {
        name: "lab",
        manager: "apt",
        indexAgeSeconds: 300,
        more: false,
        updates: [
          { package: "openssl", version: "3.1", security: true },
          { package: "rsync", version: "1.1", security: false },
        ],
      },
    ],
    failed: [{ name: "shed", reason: "not reached", problem: "not reached" }],
  });
  expect(calls()).not.toContain("apt-get");
});

test("gives at most 100 updates, and says if there are more", async () => {
  const { output } = await setup("apt", "many").run("read-linux-updates");
  expect(output).toMatchObject({
    hosts: [{ more: true, updates: Array(100).fill({ package: "openssl" }) }],
  });
});

test("installs only security updates of apt, and says what went wrong halfway", async () => {
  const { run, calls } = setup("apt", "partial");
  expect(
    (await run("install-linux-updates", { mode: "security" })).output,
  ).toMatchObject({
    hosts: [
      {
        manager: "apt",
        changed: true,
        changes: [
          { package: "openssl:amd64", before: ["3.0"], after: ["3.1"] },
        ],
        problem:
          "E: Sub-process returned an error code\nIt ended with the code 100",
      },
    ],
    failed: [],
  });
  expect(calls()).toMatch(/--only-upgrade install openssl\n/u);
});

test("does not guess which updates are for security if apt has no such repository", async () => {
  const { run, calls } = setup("apt", "no-security");
  expect((await run("read-linux-updates")).output).toMatchObject({
    hosts: [{ updates: [{ security: null }, { security: null }] }],
  });
  expect(
    (await run("install-linux-updates", { mode: "security" })).output,
  ).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("security updates") }],
  });
  expect(calls()).not.toContain("install");
});

test("uses what DNF says about security and a reboot", async () => {
  const { run } = setup("dnf");
  expect((await run("read-linux-updates")).output).toMatchObject({
    hosts: [
      {
        manager: "dnf",
        rebootNeeded: true,
        indexAgeSeconds: null,
        updates: [
          {
            package: "openssl.x86_64",
            version: "1:3.1-1.fc43",
            security: true,
          },
          { package: "rsync.x86_64", version: "1.1-1.fc43", security: false },
        ],
      },
    ],
  });
  expect(
    (await run("install-linux-updates", { mode: "security" })).output,
  ).toMatchObject({
    hosts: [
      {
        changed: true,
        rebootNeeded: true,
        changes: [
          {
            package: "kernel-core.x86_64",
            before: ["0:6.1-1.fc43", "0:6.2-1.fc43"],
            after: ["0:6.1-1.fc43", "0:6.2-1.fc43", "0:6.3-1.fc43"],
          },
          {
            package: "openssl.x86_64",
            before: ["1:3.0-1.fc43"],
            after: ["1:3.1-1.fc43"],
          },
        ],
      },
    ],
  });
});

test("gives no list of updates if DNF fails or changes its format", async () => {
  for (const [mode, reason] of [
    ["dnf-error", "Failed to download metadata"],
    ["dnf-malformed", "cannot read its answer"],
    ["check-killed", "137"],
  ] as const) {
    expect(
      (await setup("dnf", mode).run("read-linux-updates")).output,
    ).toMatchObject({
      hosts: [],
      failed: [{ reason: expect.stringContaining(reason) }],
    });
  }
});

test("does not say that Alpine has no security updates, because it does not know", async () => {
  const { run, calls } = setup("apk");
  expect((await run("read-linux-updates")).output).toMatchObject({
    hosts: [
      {
        manager: "apk",
        updates: [
          { package: "busybox-extras", version: "1.37.0-r2", security: null },
          { package: "test-10", version: "1.3_rc1-r1", security: null },
        ],
      },
    ],
  });
  expect(
    (await run("install-linux-updates", { mode: "security" })).output,
  ).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("Alpine") }],
  });
  expect(calls()).not.toMatch(/apk (?:update|upgrade)/u);
  expect(
    (await run("install-linux-updates", { mode: "all" })).output,
  ).toMatchObject({
    hosts: [{ changed: true, changes: [{ package: "busybox-extras" }] }],
  });
});

test("does not take a missing list of packages for no updates", async () => {
  for (const pm of ["apt", "apk"] as const) {
    const { run, calls } = setup(pm, "no-index");
    expect((await run("read-linux-updates")).output).toMatchObject({
      hosts: [],
      failed: [{ reason: expect.stringContaining(`Run ${pm} update first`) }],
    });
    expect(calls()).not.toContain("update");
  }
});

test("installs nothing if one name is wrong, and nothing that is there", async () => {
  const { run, calls } = setup("apt");
  const ensure = async (...packages: ReadonlyArray<string>) =>
    (await run("ensure-linux-packages", { packages })).output;
  expect(await ensure("tree", "tre")).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("the name tre") }],
  });
  expect(calls()).not.toContain("install tree");
  expect(await ensure("zlib1g", "tree", "g++")).toMatchObject({
    hosts: [
      {
        changed: true,
        changes: [
          { package: "g++:amd64", before: [], after: ["14.2"] },
          { package: "tree:amd64", before: [], after: ["2.1"] },
        ],
      },
    ],
  });
  expect(calls()).toMatch(/install tree g\+\+\n/u);
  const before = calls().match(/^apt-get /gmu)?.length;
  expect(await ensure("zlib1g", "tree", "g++")).toMatchObject({
    hosts: [{ changed: false, changes: [] }],
  });
  expect(calls().match(/^apt-get /gmu)).toHaveLength(before ?? 0);
});

test("installs packages of DNF and APK, and not two times", async () => {
  for (const [pm, name] of [
    ["dnf", "gcc-c++"],
    ["apk", "tree"],
  ] as const) {
    const { run, calls } = setup(pm);
    for (const changed of [true, false]) {
      expect(
        (await run("ensure-linux-packages", { packages: [name] })).output,
      ).toMatchObject({ hosts: [{ changed }], failed: [] });
    }
    expect(calls().match(/ (?:install|add) /gu)).toHaveLength(1);
  }
});

test("gives the words of apt if another program has its lock", async () => {
  const { output } = await setup("apt", "apt-lock").run(
    "install-linux-updates",
    {
      mode: "all",
    },
  );
  expect(output).toMatchObject({
    hosts: [
      {
        changed: false,
        problem: expect.stringContaining("Could not get lock"),
      },
    ],
  });
});

test("installs all updates without the removal of a package", async () => {
  const { run, calls } = setup("apt");
  expect(
    (await run("install-linux-updates", { mode: "all" })).output,
  ).toMatchObject({
    hosts: [{ changed: true }],
    failed: [],
  });
  expect(calls()).not.toContain("dist-upgrade");
});

test("changes no package without root", async () => {
  const { run, calls } = setup("apt", "no-root");
  for (const [name, input] of [
    ["install-linux-updates", { mode: "all" }],
    ["ensure-linux-packages", { packages: ["tree"] }],
  ] as const) {
    expect((await run(name, input)).output).toMatchObject({
      hosts: [],
      failed: [{ reason: expect.stringContaining("Only root") }],
    });
  }
  expect(calls()).not.toContain("apt-get");
});

test("sets if a service runs and starts at boot, and not two times", async () => {
  const { run, calls } = setup("apt");
  const ensure = async (enabled: boolean, running: boolean) =>
    (
      await run("ensure-linux-service", {
        service: "demo.service",
        enabled,
        running,
      })
    ).output;
  const on = { activeState: "active", unitFileState: "enabled" };
  const off = { activeState: "inactive", unitFileState: "disabled" };
  for (const changed of [true, false]) {
    expect(await ensure(true, true)).toMatchObject({
      hosts: [{ matched: true, changed, ...on }],
    });
  }
  expect(calls().match(/ enable -- /gu)).toHaveLength(1);
  expect(calls().match(/ start -- /gu)).toHaveLength(1);
  expect(await ensure(false, false)).toMatchObject({
    hosts: [{ matched: true, changed: true, ...off }],
  });
});

test("refuses another name of a service, and says why a start failed", async () => {
  const given = { service: "demo.service", enabled: true, running: true };
  const alias = setup("apt", "alias");
  expect((await alias.run("ensure-linux-service", given)).output).toMatchObject(
    {
      hosts: [],
      failed: [{ reason: expect.stringContaining("exactly the name") }],
    },
  );
  expect(alias.calls()).not.toContain(" enable ");
  const killed = setup("apt", "id-killed");
  expect(
    (await killed.run("ensure-linux-service", given)).output,
  ).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("137") }],
  });
  expect(killed.calls()).not.toContain(" enable ");
  expect(
    (await setup("apt", "start-error").run("ensure-linux-service", given))
      .output,
  ).toMatchObject({
    hosts: [],
    failed: [{ reason: "Job for demo.service failed" }],
  });
});

test("gives the end of the logs of at most 5 failed services", async () => {
  const { output, text, sshBytes } = await setup("apt").run(
    "read-linux-failed-services",
    { hosts: [{ name: "lab", address: "capture" }] },
  );
  // Two of the logs are cut, each at 36,003.
  expect(sshBytes).toBeLessThan(75_000);
  expect(output).toMatchObject({
    hosts: [
      {
        more: true,
        services: [
          {
            service: "demo0.service",
            truncated: true,
            log: expect.stringContaining("journal line 20"),
          },
          {
            service: "demo1.service",
            truncated: false,
            log: expect.stringContaining("insufficient permissions"),
          },
          {
            service: "demo2.service",
            truncated: true,
            log: "X".repeat(4000),
          },
          {
            service: "demo3.service",
            truncated: true,
            log: `${"\nTOKEN=<hidden>".repeat(4)}\n10.0.0.5: refused`,
          },
          { service: "demo4.service", log: expect.stringContaining("137") },
        ],
      },
    ],
    failed: [],
  });
  // It got as many lines as it asked for, so there are more, also if two keys have most of them.
  const { run } = setup("apt", "keys");
  const keys = await run("read-linux-failed-services");
  expect(keys.text).not.toContain("n0body");
  expect(keys.output).toMatchObject({
    hosts: [
      {
        services: {
          0: {
            log: expect.stringMatching(/^\nrefused\n/u),
            truncated: true,
          },
        },
      },
    ],
  });
  expect(text).not.toContain("discarded");
  expect(text).not.toContain("n0body");
});

test("reports a package manager that exits without printing a reason", async () => {
  expect(
    (
      await setup("apt", "apt-killed").run("install-linux-updates", {
        mode: "all",
      })
    ).output,
  ).toMatchObject({
    hosts: [{ changed: false, problem: expect.stringContaining("137") }],
    failed: [],
  });
});

test("does not change packages if APK cannot read the installed package list", async () => {
  const { run, calls } = setup("apk", "apk-list-killed");
  expect(
    (await run("install-linux-updates", { mode: "all" })).output,
  ).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("137") }],
  });
  expect(calls()).not.toContain("apk upgrade");
});

test("does not treat a failed APT policy query as no security repository", async () => {
  expect(
    (await setup("apt", "policy-killed").run("read-linux-updates")).output,
  ).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("137") }],
  });
});

test("ignores a missing os-release file without printing to SSH stderr", async () => {
  const { output, sshStderr } = await setup("apt", "no-os-release").run(
    "read-linux-updates",
    { hosts: [{ name: "lab", address: "capture" }] },
  );
  expect(output).toMatchObject({ hosts: [{ rebootNeeded: null }], failed: [] });
  expect(sshStderr).toBe("");
});

test("a service that is enabled only until the next start does not count as enabled", async () => {
  const { run, calls } = setup("apt", "runtime");
  const ensure = async (enabled: boolean) =>
    (
      await run("ensure-linux-service", {
        service: "demo.service",
        enabled,
        running: false,
      })
    ).output;
  expect(await ensure(false)).toMatchObject({
    hosts: [
      { matched: true, changed: false, unitFileState: "enabled-runtime" },
    ],
  });
  expect(calls()).not.toMatch(/ (?:en|dis)able /u);
  expect(await ensure(true)).toMatchObject({
    hosts: [{ matched: true, changed: true, unitFileState: "enabled" }],
  });
});

test("reports other unit file states without disabling units that are not enabled", async () => {
  const input = { service: "demo.service", enabled: false, running: false };
  for (const state of ["static", "indirect", "generated"]) {
    const { run, calls } = setup("apt", state);
    expect((await run("ensure-linux-service", input)).output).toMatchObject({
      hosts: [{ matched: true, changed: false, unitFileState: state }],
      failed: [],
    });
    expect(calls()).not.toContain(" disable ");
  }
  const masked = setup("apt", "masked");
  expect(
    (await masked.run("ensure-linux-service", input)).output,
  ).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("No unit is loaded") }],
  });
  expect(masked.calls()).not.toContain(" disable ");
});

test("says for each package manager that there is no such package", async () => {
  for (const manager of ["apt", "dnf", "apk"] as const) {
    expect(
      (await setup(manager).run("ensure-linux-packages", { packages: ["tre"] }))
        .output,
    ).toMatchObject({
      hosts: [],
      failed: [{ reason: expect.stringContaining("There is no") }],
    });
  }
});

test("does not install any package if APT has a name but no candidate", async () => {
  const { run, calls } = setup("apt");
  expect(
    (await run("ensure-linux-packages", { packages: ["tree", "old"] })).output,
  ).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("old") }],
  });
  expect(calls()).not.toMatch(/apt-get .* install /u);
});
