import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";

// Each test starts Suco some times, and a busy computer needs more than the usual 5 seconds for that.
setDefaultTimeout(60_000);

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const ROOT = mkdtempSync(join(tmpdir(), "suco-docker-"));
const ID = "a".repeat(64);
const OLD = `sha256:${"b".repeat(64)}`;
const NEW = `sha256:${"c".repeat(64)}`;

const DOCKER = `#!${process.execPath}
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const [one, two] = args;
const mode = process.env.FAKE_MODE;
const dir = process.env.HOME;
const folder = mode === 'brackets' ? dir + '/a[1]' : dir;
const seen = dir + '/changed';
const changed = existsSync(seen);
const project = args.some((arg) => arg.includes('com.docker.compose.project=shop'));
appendFileSync(dir + '/calls', JSON.stringify(args) + '\\n');
if (one === 'system' && two === 'df') {
  console.log(JSON.stringify({Type:'Images',TotalCount:'3',Active:'2',Size:'8MB',Reclaimable:'2MB (25%)'}));
} else if (one === 'container' && two === 'ls') {
  const format = args[args.indexOf('--format') + 1];
  if (project && mode === 'none') process.exit();
  if (format.includes('working_dir')) {
    console.log(folder + '|' + folder + '/compose.yaml,' + folder + '/more.yaml|' + folder + '/shop.env');
    if (mode === 'two-places') console.log('/other|/other/compose.yaml|');
  } else if (format.includes('compose.service')) console.log('web');
  else if (mode === 'many') console.log(Array(101).fill('${ID}').join('\\n'));
  else console.log('${ID}');
} else if (one === 'container' && two === 'inspect') {
  if (mode === 'malformed') { console.log('not json'); process.exit(); }
  const format = args[3];
  if (format === '{{.Name}}') { console.log('/web'); process.exit(); }
  if (format.includes('.Config.Env')) process.exit(3);
  const sampled = existsSync(dir + '/sampled');
  if (changed) writeFileSync(dir + '/sampled', '');
  const value = {
    id:'${ID}', name:'/web', image:'busybox:stable', imageId: changed && mode !== 'same' ? '${NEW}' : '${OLD}',
    state: changed && mode === 'crash' ? 'exited' : 'running', health: null, restarts: 0,
    startedAt: changed && mode === 'flapping' && sampled ? 'later' : 'before',
    ports: {'80/tcp':[{HostIp:'0.0.0.0',HostPort:'8080'}], '81/tcp':null},
    project:mode === 'standalone' ? null : 'shop', service:mode === 'standalone' ? null : 'web',
    Env:['PASSWORD=DO_NOT_RETURN']
  };
  for (const arg of args.slice(5)) console.log(JSON.stringify(value));
} else if (one === 'container' && two === 'logs') {
  if (args.at(-1) !== 'web') process.exit(5);
  if (mode === 'logs-error') { console.error('configured logging driver does not support reading'); process.exit(1); }
  if (mode === 'big-log') { console.log('x'.repeat(100000)); process.exit(); }
  if (mode === 'cut-key') { console.log(['PASSWORD=' + 'n0body'.repeat(7000), ...Array(7).fill('TOKEN=' + 'n0body'.repeat(800)), 'dial tcp 10.0.0.5: refused'].join('\\n')); process.exit(); }
  if (mode === 'wide-log') { console.log('x'.repeat(10000)); process.exit(); }
  if (['long-key', 'three-keys', 'blank-end'].includes(mode)) {
    const key = ['-----BEGIN PRIVATE ' + 'KEY-----', ...Array(50).fill('n0body'), '-----END PRIVATE ' + 'KEY-----'];
    const all = [...(mode === 'long-key' ? key : [key, key, key].flat()), 'recent', ...Array(mode === 'blank-end' ? 5 : 0).fill('')];
    console.log(all.slice(-Number(args[args.indexOf('--tail') + 1])).join('\\n')); process.exit();
  }
  if (mode === 'half-log') { console.log('PASSWORD=n0body'); console.error('Error response from daemon: gone'); process.exit(1); }
  console.log('old'); console.log('recent'); console.error('error stream');
} else if (one === 'container' && two === 'restart') {
  if (args.at(-1) !== 'web') process.exit(5);
  writeFileSync(seen, '');
} else if (one === 'compose' && args.includes('pull')) {
  const { COMPOSE_PROFILES, COMPOSE_ENV_FILES, COMPOSE_FILE, COMPOSE_REMOVE_ORPHANS } = process.env;
  if (COMPOSE_PROFILES !== undefined || COMPOSE_ENV_FILES !== undefined || COMPOSE_FILE !== undefined || COMPOSE_REMOVE_ORPHANS !== 'false') {
    console.error('Compose inherited shell settings'); process.exit(5);
  }
  if (mode === 'pull-error') { console.error('no such image'); process.exit(1); }
} else if (one === 'compose' && args.includes('up')) {
  if (!args.includes('--detach') || !args.includes('--no-build') || args.at(-1) !== 'web') process.exit(5);
  if (mode !== 'same') writeFileSync(seen, '');
  if (mode === 'up-error') { console.error('port is taken'); process.exit(1); }
} else if (one === 'compose' && args.includes('ps')) {
  console.log({job:'exited  0', failed:'exited  1', 'not-ready':'running unhealthy 0'}[mode] ?? 'running healthy 0');
} else process.exit(3);
`;

const SSH = `#!/bin/sh
while [ "$1" != -- ]; do shift; done
shift
[ "$1" != offline ] || exit 255
if [ "$1" = lost ]; then printf 'suco-started\n'; exit 255; fi
if [ "$1" = capture ]; then
  status=0
  sh -c "$2" >"$HOME/ssh-out" || status=$?
  cat "$HOME/ssh-out"
  exit "$status"
fi
exec sh -c "$2"
`;

const fake = (home: string, file: string, script: string) =>
  writeFileSync(join(home, file), script, { mode: 0o700 });

const ADDED_DOCKER = join(ROOT, "added");
beforeAll(() => {
  mkdirSync(ADDED_DOCKER);
  addFor(ADDED_DOCKER, "docker");
});

const run = (name: string, input: (home: string) => object, mode = "") => {
  const home = mkdtempSync(join(ROOT, "home-"));
  cpSync(join(ADDED_DOCKER, ".agents"), join(home, ".agents"), {
    recursive: true,
  });
  fake(home, "docker", DOCKER);
  fake(home, "ssh", SSH);
  fake(home, "sudo", '#!/bin/sh\n[ "$1" = -n ] || exit 1\nshift\nexec "$@"\n');
  fake(home, "sleep", "#!/bin/sh\nexit 0\n");
  fake(
    home,
    "date",
    '#!/bin/sh\ncase "$(cat "$HOME/clock" 2>/dev/null)" in 2) echo 1000;; 1) echo 0; echo 2 >"$HOME/clock";; *) echo 0; echo 1 >"$HOME/clock";; esac\n',
  );
  if (mode === "brackets") {
    for (const folder of ["a[1]", "a1"]) {
      mkdirSync(join(home, folder));
      for (const file of ["compose.yaml", "more.yaml", "shop.env"]) {
        writeFileSync(join(home, folder, file), "");
      }
    }
  }
  mkdirSync(join(home, "work"));
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [
      process.execPath,
      MAIN,
      "run",
      name,
      "--input",
      JSON.stringify(input(home)),
    ],
    {
      cwd: join(home, "work"),
      env: {
        HOME: home,
        SUCO_DATA: "memory",
        PATH: `${home}:${process.env["PATH"] ?? ""}`,
        FAKE_MODE: mode,
        COMPOSE_PROFILES: "other",
        COMPOSE_ENV_FILES: "wrong.env",
        COMPOSE_FILE: "wrong.yaml",
        COMPOSE_REMOVE_ORPHANS: "true",
      },
    },
  );
  const text = String(exitCode === 0 ? stdout : stderr);
  const output = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown))(text);
  return {
    output,
    text,
    calls: readFileSync(join(home, "calls"), "utf8"),
    sshBytes: statSync(join(home, "ssh-out"), { throwIfNoEntry: false })?.size,
  };
};

afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

test("lists container state and disk use over SSH without exposing environment variables", () => {
  const { output, text } = run("read-docker-inventory", () => ({
    sudo: true,
    hosts: [
      { name: "office", address: "office" },
      { name: "shed", address: "offline" },
      { name: "shed2", address: "lost" },
    ],
  }));
  expect(output).toEqual({
    hosts: [
      {
        name: "office",
        more: false,
        containers: [
          {
            id: ID,
            name: "web",
            project: "shop",
            service: "web",
            image: "busybox:stable",
            imageId: OLD,
            state: "running",
            health: null,
            restarts: 0,
            startedAt: "before",
            ports: ["0.0.0.0:8080->80/tcp"],
          },
        ],
        disk: [
          {
            type: "Images",
            count: 3,
            active: 2,
            size: "8MB",
            reclaimable: "2MB (25%)",
          },
        ],
      },
    ],
    failed: [
      { name: "shed", reason: "not reached", problem: "not reached" },
      { name: "shed2", reason: "connection lost", problem: "connection lost" },
    ],
  });
  expect(text).not.toContain("DO_NOT_RETURN");
});

test("flags an inventory that exceeds 100 containers", () => {
  const { output } = run("read-docker-inventory", () => ({}), "many");
  expect(output).toMatchObject({
    hosts: [
      {
        more: true,
        containers: Array(100).fill(expect.objectContaining({ id: ID })),
      },
    ],
  });
});

test("says that it cannot read another answer", () => {
  const { output } = run("read-docker-inventory", () => ({}), "malformed");
  expect(output).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("Suco cannot read") }],
  });
});

test("returns the end of stdout and stderr and says that older lines are missing", () => {
  expect(
    run(
      "read-docker-logs",
      () => ({ container: "web", lines: 2 }),
      "standalone",
    ).output,
  ).toEqual({
    hosts: [
      { name: "this computer", log: "recent\nerror stream", truncated: true },
    ],
    failed: [],
  });
});

test("caps large log lines and gives the reason of Docker", () => {
  const logs = run(
    "read-docker-logs",
    () => ({ container: "web", hosts: [{ name: "lab", address: "capture" }] }),
    "big-log",
  );
  expect(logs.sshBytes).toBeLessThan(48_050);
  expect(logs.text).not.toContain("x".repeat(8001));
  expect(logs.output).toMatchObject({ hosts: [{ truncated: true }] });
  const failed = run(
    "read-docker-logs",
    () => ({ container: "web" }),
    "logs-error",
  );
  expect(failed.output).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("does not support") }],
  });
});

test("hides secrets in logs, also one that starts before the lines that you get", () => {
  const read = (mode: string, lines: number) =>
    run("read-docker-logs", () => ({ container: "web", lines }), mode);
  const cut = read("cut-key", 100);
  expect(cut.text).not.toContain("n0body");
  expect(cut.output).toMatchObject({
    hosts: [
      {
        log: `${"\nTOKEN=<hidden>".repeat(7)}\ndial tcp 10.0.0.5: refused`,
        truncated: true,
      },
    ],
  });
  expect(read("long-key", 2).output).toMatchObject({
    hosts: [{ log: "<key>\nrecent", truncated: false }],
  });
  // Docker gives only the end of the first key.
  for (const some of [read("three-keys", 10), read("blank-end", 15)]) {
    expect(some.text).not.toContain("n0body");
    expect(some.output).toMatchObject({
      hosts: [{ log: "\nrecent", truncated: true }],
    });
  }
  expect(read("wide-log", 2).output).toMatchObject({
    hosts: [{ log: "x".repeat(7999), truncated: true }],
  });
  expect(read("half-log", 2).output).toMatchObject({
    hosts: [],
    failed: [{ reason: "Error response from daemon: gone" }],
  });
});

test("rejects a nonexact container name without a restart", () => {
  const { output, calls } = run("restart-docker-container", () => ({
    container: "we",
  }));
  expect(output).toMatchObject({
    hosts: [],
    failed: [{ reason: expect.stringContaining("exact") }],
  });
  expect(calls).not.toContain('"restart"');
});

test("reports a container that exits after restart", () => {
  const stable = run(
    "restart-docker-container",
    () => ({ container: "web" }),
    "standalone",
  );
  expect(stable.output).toMatchObject({
    hosts: [{ stayedUp: true, container: { project: null } }],
    failed: [],
  });
  const crash = run(
    "restart-docker-container",
    () => ({ container: "web" }),
    "crash",
  );
  expect(crash.output).toMatchObject({
    hosts: [{ stayedUp: false, container: { state: "exited" } }],
    failed: [],
  });
});

const update = (mode = "") =>
  run(
    "update-docker-compose",
    () => ({ project: "shop", waitSeconds: 5 }),
    mode,
  );

test("updates the services that are there, with the files of the project", () => {
  for (const mode of ["", "same", "job"]) {
    const { output, calls } = update(mode);
    expect(output).toMatchObject({
      hosts: [
        {
          ready: true,
          images: [
            { service: "web", before: OLD, after: mode === "same" ? OLD : NEW },
          ],
          containers: [{ name: "web" }],
        },
      ],
      failed: [],
    });
    expect(calls).toMatch(
      /"--project-name","shop","--project-directory","([^"]+)","--file","\1\/compose.yaml","--file","\1\/more.yaml","--env-file","\1\/shop.env","pull","--quiet","--policy","always","--ignore-buildable","web"/u,
    );
    expect(calls).toContain(
      '"up","--detach","--no-build","--pull","never","web"',
    );
  }
});

test("ignores inherited Compose settings and keeps brackets in project paths", () => {
  const { output, calls } = update("brackets");
  expect(output).toMatchObject({ hosts: [{ ready: true }], failed: [] });
  expect(calls).toMatch(
    /"--file","[^"]+\/a\[1\]\/compose.yaml","--file","[^"]+\/a\[1\]\/more.yaml","--env-file","[^"]+\/a\[1\]\/shop.env"/u,
  );
});

test("changes nothing if the project is not there, or comes from two places", () => {
  for (const [mode, reason] of [
    ["none", "no container of the project shop"],
    ["two-places", "different files"],
  ] as const) {
    const { output, calls } = update(mode);
    expect(output).toMatchObject({
      hosts: [],
      failed: [{ reason: expect.stringContaining(reason) }],
    });
    expect(calls).not.toContain('"pull"');
  }
});

test("says what Compose said if it failed, and does not run up after a failed pull", () => {
  for (const [mode, problem] of [
    ["pull-error", "no such image"],
    ["up-error", "port is taken"],
  ] as const) {
    const { output, calls } = update(mode);
    expect(output).toMatchObject({
      hosts: [{ ready: false, problem, containers: [{ service: "web" }] }],
      failed: [],
    });
    expect(calls.includes('"up"')).toBe(mode === "up-error");
  }
});

test("a service that is not healthy or has failed is not ready", () => {
  for (const mode of ["not-ready", "failed"]) {
    const [host] = Schema.decodeUnknownSync(
      Schema.Struct({ hosts: Schema.Array(Schema.Json) }),
    )(update(mode).output).hosts;
    expect(host).toMatchObject({ ready: false });
    expect(host).not.toHaveProperty("problem");
  }
});

test("detects a restart loop even when both observations show running", () => {
  expect(
    run("restart-docker-container", () => ({ container: "web" }), "flapping")
      .output,
  ).toMatchObject({
    hosts: [{ stayedUp: false, container: { state: "running" } }],
    failed: [],
  });
});
