import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addFor } from "./fixtures/add.ts";
import { fileChange } from "./fixtures/file-change.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

/**
 * The programs of a Mac, as launchctl(1), launchd.plist(5) and plutil(1) of Apple describe them. A
 * service that launchd has is a file in `jobs`, with its PID and its last exit status.
 */
const MAC = `import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
const fakes = process.env.FAKES;
const [name, ...args] = process.argv.slice(2);
appendFileSync(fakes + "/log", [name, ...args].join(" ") + "\\n");
const fail = (text, code = 1) => { console.error(text); process.exit(code); };
const has = (file) => existsSync(fakes + "/" + file);
const parse = (xml) => {
  const tokens = [...xml.matchAll(/<(\\/?)(dict|array|key|string|integer|true|false|date|data)(\\/?)>([^<]*)/g)];
  const next = () => {
    const [, end, tag, empty, text] = tokens.shift() ?? fail("Property List error: Unexpected end of file");
    const close = () => tokens.shift();
    if (end) return undefined;
    if (tag === "true" || tag === "false") return tag === "true";
    if (tag === "integer") { close(); return Number(text); }
    if (tag === "key" || tag === "string") { if (!empty) close(); return empty ? "" : text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"); }
    if (tag === "array") { const all = []; for (let one = next(); one !== undefined; one = next()) all.push(one); return all; }
    if (tag === "dict") { const all = {}; for (let key = next(); key !== undefined; key = next()) all[key] = next(); return all; }
    return fail("invalid object in plist for destination format");
  };
  return next();
};
const write = (value) =>
  typeof value === "boolean" ? \`<\${value}/>\`
  : typeof value === "number" ? \`<integer>\${value}</integer>\`
  : typeof value === "string" ? \`<string>\${value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</string>\`
  : Array.isArray(value) ? \`<array>\${value.map(write).join("")}</array>\`
  : \`<dict>\${Object.entries(value).map(([key, one]) => \`<key>\${key}</key>\${write(one)}\`).join("")}</dict>\`;
if (name === "id") console.log("501");
if (name === "plutil") {
  const [, to, , , file] = args;
  if (to === "json") console.log(JSON.stringify(parse(readFileSync(file, "utf8"))));
  else if (has("broken")) fail("plutil is broken");
  else writeFileSync(args[2], '<?xml version="1.0" encoding="UTF-8"?>\\n<plist version="1.0">' + write(JSON.parse(readFileSync(args[2], "utf8"))) + "</plist>");
}
if (name === "launchctl") {
  const jobs = fakes + "/jobs/";
  const [what, target, file] = args;
  const label = basename(target ?? "");
  if (what === "managername") console.log(has("ssh") ? "Background" : "Aqua");
  if (what === "print-disabled") console.log('disabled services = {\\n\\t"suco.backup.old" => disabled\\n\\t"suco.backup" => ' + (has("disabled") ? "disabled" : "enabled") + "\\n}");
  if (what === "list") {
    // The program needs some time to end.
    if (has("ending") && Date.now() - statSync(fakes + "/ending").mtimeMs > 120) {
      rmSync(jobs + "suco.backup");
      rmSync(fakes + "/ending");
    }
    console.log(has("head") ? "{" : "PID\\tStatus\\tLabel");
    if (has("row")) console.log('"Label" = "suco.backup";');
    for (const job of readdirSync(jobs)) console.log(readFileSync(jobs + job, "utf8") + "\\t" + job);
  }
  if (what === "bootout") {
    if (target !== "gui/501/" + label || !existsSync(jobs + label)) fail("Boot-out failed: 3: No such process", 3);
    if (has("stuck")) { rmSync(jobs + label); fail("Boot-out failed: 36: Operation now in progress", 36); }
    writeFileSync(fakes + "/ending", "");
  }
  if (what === "bootstrap") {
    const { Label, RunAtLoad, KeepAlive, StartInterval } = parse(readFileSync(file, "utf8"));
    if (has("liar")) writeFileSync(jobs + Label, "-\\t0");
    if (target !== "gui/501" || has("refuses") || StartInterval === 13 || statSync(file).mode & 0o022) fail("Bootstrap failed: 5: Input/output error", 5);
    if (has("silent")) process.exit();
    // After that, nobody can read the list.
    if (has("blind")) writeFileSync(fakes + "/head", "");
    if (existsSync(jobs + Label)) fail("Bootstrap failed: 37: Operation already in progress", 37);
    writeFileSync(jobs + Label, (RunAtLoad || KeepAlive ? "4242" : "-") + "\\t0");
  }
}
`;

const home = realpathSync(mkdtempSync(join(tmpdir(), "suco-launchd-")));
const AGENTS = join(home, "Library/LaunchAgents");
const write = (name: string, text = "") => {
  mkdirSync(dirname(join(home, name)), { recursive: true });
  writeFileSync(join(home, name), text);
};
const program = (name: string, text: string) => {
  write(`bin/${name}`, text);
  chmodSync(join(home, "bin", name), 0o755);
};
const read = (name: string) => readFileSync(join(home, name), "utf8");
const plist = (content: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${content}
</dict>
</plist>
`;
const label = (name: string) => `<key>Label</key><string>${name}</string>`;
const agent = (name: string, content: string) => {
  write(`Library/LaunchAgents/${name}.plist`, plist(content));
};
/** Give launchd a service. */
const job = (name: string, state = "-\t0") => {
  write(`fakes/jobs/${name}`, state);
};

const commandFor = (ability: string, input: object) => [
  process.execPath,
  MAIN,
  "run",
  ability,
  "--input",
  JSON.stringify(input),
];
const env = {
  PATH: `${join(home, "bin")}:${process.env["PATH"] ?? ""}`,
  HOME: home,
  FAKES: join(home, "fakes"),
  SUCO_DATA: "memory",
};
const suco = async (ability: string, input: object, how?: typeof asProgram) =>
  // It looks each 500 ms if a program has ended.
  (await runAbility(ability, input, { folder: home, env, speed: 10 }, how))
    .output;
const refused = (reason: string) => ({
  error: { _tag: "LaunchdFailed", reason: expect.stringContaining(reason) },
});
/** What `launchctl` had to change. */
const changes = () =>
  read("fakes/log")
    .split("\n")
    .filter((line) => line.startsWith("launchctl boot"));

beforeAll(() => {
  addFor(home, "launchd");
});
beforeEach(() => {
  for (const name of [
    "mac.js",
    "bin",
    "fakes",
    "Library",
    "logs",
    "not-a-program",
    "private",
    "elsewhere",
  ]) {
    rmSync(join(home, name), { recursive: true, force: true });
  }
  write("mac.js", MAC);
  for (const name of ["id", "launchctl", "plutil"]) {
    program(
      name,
      `#!/bin/sh\nexec "${process.execPath}" "${home}/mac.js" ${name} "$@"\n`,
    );
  }
  write("fakes/log");
  mkdirSync(join(home, "fakes/jobs"));
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const LABEL = "suco.backup";
const FILE = `Library/LaunchAgents/${LABEL}.plist`;
const LOG_FILE = join(home, `Library/Logs/${LABEL}.log`);
const BACKUP = {
  label: LABEL,
  command: ["/bin/sh", "-c", "echo '<done>' & true"],
  at: [
    { Minute: 30, Hour: 3 },
    { Minute: 0, Weekday: 0 },
  ],
};
const services = () => suco("read-launchd-services", {});
const ensure = (input: object = {}) =>
  suco("ensure-launchd-service", { ...BACKUP, ...input });
const remove = (name = LABEL) =>
  suco("remove-launchd-service", { label: name });
const readLog = (input: object = {}) =>
  suco("read-launchd-log", { label: LABEL, ...input });
const isLoaded = () => existsSync(join(home, "fakes/jobs", LABEL));

test("the services of the user are listed, with what launchd and their files say", async () => {
  expect(await suco("read-launchd-services", {}, asProgram)).toEqual({
    services: [],
  });
  // From https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup.
  agent(
    "com.example.happybirthday",
    `${label("com.example.happybirthday")}
    <key>ProgramArguments</key><array><string>/usr/local/bin/happy</string><string>a &amp; b</string></array>
    <key>EnvironmentVariables</key><dict><key>TOKEN</key><string>private</string></dict>
    <key>StartCalendarInterval</key>
    <dict><key>Day</key><integer>11</integer><key>Hour</key><integer>0</integer><key>Minute</key><integer>0</integer><key>Month</key><integer>7</integer></dict>`,
  );
  agent(
    "other-name",
    `${label("com.example.web")}<key>Program</key><string>/opt/web</string>`,
  );
  agent("com.example.old", "<key>Date</key><date>2026-01-01T00:00:00Z</date>");
  write("Library/LaunchAgents/notes.txt");
  job("com.example.web", "731\t-15");
  job("com.example.old", "-\t78");
  job("com.apple.Finder", "612\t0");
  expect(await services()).toEqual({
    services: [
      {
        label: "com.example.happybirthday",
        file: join(AGENTS, "com.example.happybirthday.plist"),
        command: ["/usr/local/bin/happy", "a & b"],
        loaded: false,
      },
      {
        label: "com.example.old",
        file: join(AGENTS, "com.example.old.plist"),
        problem: expect.stringContaining("invalid object in plist"),
        command: null,
        loaded: true,
        lastExitCode: 78,
      },
      {
        label: "com.example.web",
        file: join(AGENTS, "other-name.plist"),
        command: ["/opt/web"],
        loaded: true,
        pid: 731,
        lastExitCode: -15,
      },
    ],
  });
  expect(changes()).toEqual([]);
}, 60_000);

test("on another system or in another session, nothing happens", async () => {
  write("fakes/ssh");
  for (const ability of [services, ensure, remove, readLog]) {
    expect(await ability()).toMatchObject(refused("Here it is: Background"));
  }
  rmSync(join(home, "bin/launchctl"));
  for (const ability of [services, ensure, remove, readLog]) {
    expect(await ability()).toMatchObject(refused("This needs a Mac"));
  }
  expect(existsSync(AGENTS)).toBe(false);
}, 60_000);

test("a line in another form is an error, and does not mean that a service is not loaded", async () => {
  for (const [file, line] of [
    ["head", "{"],
    ["row", '"Label" = "suco.backup";'],
  ]) {
    write(`fakes/${file}`);
    job("com.example.good");
    for (const output of [await services(), await ensure(), await remove()]) {
      expect(output).toMatchObject(refused(`launchctl list: ${line}`));
    }
    rmSync(join(home, `fakes/${file}`));
  }
  expect(changes()).toEqual([]);
  expect(existsSync(AGENTS)).toBe(false);
}, 60_000);

test("a service is written and loaded once, and again if it is another one", async () => {
  const result = { file: join(home, FILE), logFile: LOG_FILE };
  agent("com.example.mine", label("com.example.mine"));
  expect(await ensure()).toEqual({ changed: true, ...result });
  const first = read(FILE);
  expect(first).toContain(
    `<dict><key>Label</key><string>${LABEL}</string><key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>echo '&lt;done&gt;' &amp; true</string></array><key>StartCalendarInterval</key><array><dict><key>Minute</key><integer>30</integer><key>Hour</key><integer>3</integer></dict><dict><key>Minute</key><integer>0</integer><key>Weekday</key><integer>0</integer></dict></array><key>StandardOutPath</key><string>${LOG_FILE}</string><key>StandardErrorPath</key><string>${LOG_FILE}</string></dict>`,
  );
  expect(statSync(join(home, FILE)).mode & 0o777).toBe(0o600);
  const files = ["com.example.mine.plist", `${LABEL}.plist`];
  expect(readdirSync(AGENTS).toSorted()).toEqual(files);
  const load = `launchctl bootstrap gui/501 ${join(home, FILE)}`;
  expect(changes()).toEqual([load]);

  expect(await ensure()).toEqual({ changed: false, ...result });
  expect(changes()).toHaveLength(1);

  // Somebody has unloaded it.
  rmSync(join(home, "fakes/jobs", LABEL));
  expect(await ensure()).toEqual({ changed: true, ...result });
  expect(read(FILE)).toBe(first);
  expect(changes()).toEqual([load, load]);

  const next = { at: undefined, everySeconds: 60, keepRunning: true };
  expect(await ensure(next)).toEqual({ changed: true, ...result });
  expect(read(FILE)).toContain(
    "<key>StartInterval</key><integer>60</integer><key>KeepAlive</key><true/>",
  );
  expect(changes().slice(2)).toEqual([
    `launchctl bootout gui/501/${LABEL}`,
    load,
  ]);
  expect(readdirSync(AGENTS).toSorted()).toEqual(files);
}, 60_000);

test("a wrong service changes nothing", async () => {
  const never = { at: undefined, atLogin: false };
  expect(await ensure(never)).toMatchObject(refused("Say when it starts"));
  write("not-a-program");
  for (const program of [
    "/bin/gone",
    "/bin",
    "bin/plutil",
    "~/backup",
    join(home, "not-a-program"),
  ]) {
    expect(await ensure({ command: [program] })).toMatchObject(
      refused(program),
    );
  }
  for (const wrong of [
    { command: [] },
    { at: [{ Hour: 3 }] },
    { at: [{ Minute: 60 }] },
    { at: [] },
    { everySeconds: 0 },
  ]) {
    expect(await ensure(wrong)).toMatchObject({ _tag: "InvalidAbilityInput" });
  }
  write("fakes/broken");
  expect(await ensure()).toMatchObject(refused("plutil is broken"));
  expect(readdirSync(AGENTS)).toEqual([]);
  rmSync(join(home, "fakes/broken"));
  write("fakes/disabled");
  expect(await ensure()).toMatchObject(
    refused(`launchctl enable gui/501/${LABEL}`),
  );
  expect(changes()).toEqual([]);
  expect(readdirSync(AGENTS)).toEqual([]);
}, 60_000);

test("Suco changes only services that it made", async () => {
  agent("com.example.web", label("com.example.web"));
  job("com.example.web");
  // A Mac usually has one file for the last one and `suco.backup`.
  for (const name of [
    "com.example.web",
    "com.apple.Finder",
    "suco./../x",
    "suco.Backup",
  ]) {
    for (const output of [await ensure({ label: name }), await remove(name)]) {
      expect(output).toMatchObject({
        _tag: "InvalidAbilityInput",
        issue: expect.stringContaining("only services that it made"),
      });
    }
  }
  // Somebody can use the name of a file of Suco for another service.
  agent(LABEL, label("com.example.web"));
  const before = read(FILE);
  for (const ability of [ensure, remove]) {
    expect(await ability()).toMatchObject(refused("It has another label"));
  }
  expect(read(FILE)).toBe(before);
  // On a Mac, this is usually the same file as the one of Suco.
  rmSync(join(home, FILE));
  for (const name of ["suco.Backup.plist", "suco.backup.PLIST"]) {
    write(`Library/LaunchAgents/${name}`, plist(label(LABEL)));
    for (const ability of [ensure, remove]) {
      expect(await ability()).toMatchObject(
        refused("It has another label or name"),
      );
    }
    rmSync(join(AGENTS, name));
  }
  expect(changes()).toEqual([]);
}, 60_000);

test("Suco follows no link", async () => {
  write("private", plist(label(LABEL)));
  mkdirSync(AGENTS, { recursive: true });
  symlinkSync(join(home, "private"), join(home, FILE));
  for (const ability of [ensure, remove]) {
    expect(await ability()).toMatchObject(refused(`${FILE} is a link`));
  }
  rmSync(AGENTS, { recursive: true });
  mkdirSync(join(home, "elsewhere"));
  symlinkSync(join(home, "elsewhere"), AGENTS);
  for (const ability of [ensure, remove]) {
    expect(await ability()).toMatchObject(refused("LaunchAgents is a link"));
  }
  expect(read("private")).toBe(plist(label(LABEL)));
  expect(readdirSync(join(home, "elsewhere"))).toEqual([]);
  expect(changes()).toEqual([]);
}, 60_000);

const uncertain = (reason: RegExp) => ({
  error: { _tag: "LaunchdUncertain", reason: expect.stringMatching(reason) },
});

test("if launchd refuses the new definition, the old one is back", async () => {
  const wrong = { everySeconds: 13 };
  const reason = "5: Input/output error. All is as it was before";
  expect(await ensure(wrong)).toMatchObject(refused(reason));
  expect(readdirSync(AGENTS)).toEqual([]);

  await ensure({ atLogin: true });
  const before = read(FILE);
  chmodSync(join(home, FILE), 0o644);
  expect(await ensure(wrong)).toMatchObject(refused(reason));
  expect(read(FILE)).toBe(before);
  expect(statSync(join(home, FILE)).mode & 0o777).toBe(0o644);
  expect(isLoaded()).toBe(true);
  expect(readdirSync(AGENTS)).toEqual([`${LABEL}.plist`]);

  // Launchd refuses the old one too.
  write("fakes/refuses");
  expect(await ensure(wrong)).toMatchObject(
    uncertain(/5: Input.* not put the old one back.*5: /su),
  );
  expect(read(FILE)).toBe(before);
  expect(readdirSync(AGENTS)).toEqual([`${LABEL}.plist`]);
}, 60_000);

test("the way back is checked, before an error says that all is as it was", async () => {
  const wrong = { everySeconds: 13 };
  // Launchd refuses the definition, and has the service.
  write("fakes/liar");
  expect(await ensure(wrong)).toMatchObject(
    uncertain(/5: Input.* not put the old one back.* it is still there/su),
  );
  rmSync(join(home, "fakes/liar"));
  await remove();
  // Launchd takes the old one again, and does not have it then.
  await ensure();
  write("fakes/silent");
  expect(await ensure(wrong)).toMatchObject(
    uncertain(/5: Input.* not put the old one back.* it is not there/su),
  );
}, 60_000);

test.each([
  ["silent", /can have .* it is not there/su],
  ["blind", /can have .* does not know this line/su],
])(
  "if launchd took a definition, and the list is %s, the definition stays",
  async (flag, reason) => {
    // There was no service, then one that was not loaded, and then another one.
    write(`fakes/${flag}`);
    const again = () => {
      rmSync(join(home, "fakes/head"), { force: true });
    };
    expect(await ensure()).toMatchObject(uncertain(reason));
    const first = read(FILE);
    again();
    job("com.example.web");
    rmSync(join(home, "fakes/jobs", LABEL), { force: true });
    expect(await ensure()).toMatchObject(uncertain(reason));
    expect(read(FILE)).toBe(first);
    again();
    job(LABEL);
    expect(await ensure({ atLogin: true })).toMatchObject(uncertain(reason));
    expect(read(FILE)).toContain("RunAtLoad");
    expect(readdirSync(AGENTS)).toEqual([`${LABEL}.plist`]);
  },
  60_000,
);

test("an error of bootout is no success, also if the service is gone", async () => {
  await ensure();
  const before = read(FILE);
  const unknown = uncertain(/36: Operation now in progress/u);
  for (const change of [() => ensure({ atLogin: true }), remove]) {
    job(LABEL);
    write("fakes/stuck");
    expect(await change()).toMatchObject(unknown);
    expect(isLoaded()).toBe(false);
    expect(read(FILE)).toBe(before);
  }
}, 60_000);

test.each([
  ["ensure-launchd-service", { ...BACKUP, atLogin: true }, [LABEL]],
  ["remove-launchd-service", { label: LABEL }, []],
])(
  "%s comes to its end after bootout, also if Suco must stop",
  async (ability, input, left) => {
    await ensure();
    const running = Bun.spawn(commandFor(ability, input), {
      cwd: home,
      env,
      stdout: "ignore",
      stderr: "ignore",
    });
    await fileChange(
      join(home, "fakes"),
      () => read("fakes/log").includes("bootout"),
      running.exited,
    );
    running.kill("SIGTERM");
    await running.exited;
    expect(readdirSync(join(home, "fakes/jobs"))).toEqual(left);
    expect(readdirSync(AGENTS)).toEqual(left.map((name) => `${name}.plist`));
    if (left.length > 0) {
      expect(read(FILE)).toContain("RunAtLoad");
    }
  },
  60_000,
);

test("a service that is removed has stopped, and its file is gone", async () => {
  expect(await remove()).toEqual({ changed: false });
  agent("com.example.web", label("com.example.web"));
  job("com.example.web");
  await ensure();
  expect(await remove()).toEqual({ changed: true });
  expect(readdirSync(AGENTS)).toEqual(["com.example.web.plist"]);
  expect(readdirSync(join(home, "fakes/jobs"))).toEqual(["com.example.web"]);
  expect(await remove()).toEqual({ changed: false });
  expect(changes().slice(1)).toEqual([`launchctl bootout gui/501/${LABEL}`]);
  // One that is not loaded has only a file, and one can also have no file.
  await ensure();
  rmSync(join(home, "fakes/jobs", LABEL));
  expect(await remove()).toEqual({ changed: true });
  job(LABEL);
  expect(await remove()).toEqual({ changed: true });
  expect(isLoaded()).toBe(false);
}, 60_000);

test("the end of the log comes from the file in the one clear definition", async () => {
  const out = join(home, "logs/out log");
  const errors = join(home, "logs/errors");
  const names = (key: string, file: string) =>
    `<key>Standard${key}Path</key><string>${file}</string>`;
  agent("x", label("com.example.x") + names("Out", out));
  const ofX = { label: "com.example.x" };
  expect(await readLog(ofX)).toMatchObject(refused("NotFound"));
  write(
    "logs/out log",
    Array.from({ length: 150 }, (_, line) => `line ${String(line + 1)}\n`).join(
      "",
    ),
  );
  expect(await readLog({ ...ofX, lines: 2 })).toEqual({
    logFile: out,
    log: "line 149\nline 150\n",
    truncated: true,
  });
  expect(await readLog(ofX)).toMatchObject({
    log: expect.stringMatching(/^line 51\n/u),
    truncated: true,
  });
  write("logs/out log", `${"x".repeat(150_000)}end`);
  expect(await readLog(ofX)).toMatchObject({
    log: `${"x".repeat(65_533)}end`,
    truncated: true,
  });
  // Suco reads only the end of the password, and most of the rest gets hidden.
  const long = "n0body".repeat(800);
  write(
    "logs/out log",
    `PASSWORD=${long}${long}\n${`TOKEN=${long}\n`.repeat(14)}10.0.0.5: refused\n`,
  );
  expect(await readLog(ofX)).toEqual({
    logFile: out,
    log: `${"\nTOKEN=<hidden>".repeat(14)}\n10.0.0.5: refused\n`,
    truncated: true,
  });
  // The file for errors goes first.
  agent(
    "x",
    label("com.example.x") + names("Out", out) + names("Error", errors),
  );
  write("logs/errors", "bad\n");
  expect(await readLog(ofX)).toEqual({
    logFile: errors,
    log: "bad\n",
    truncated: false,
  });
  rmSync(errors);
  Bun.spawnSync(["mkfifo", errors]);
  expect(await readLog(ofX)).toMatchObject(refused("is not a normal file"));

  const unclear = refused("not one clear definition");
  agent("y", label("com.example.x") + names("Out", out));
  expect(await readLog(ofX)).toMatchObject(unclear);
  agent("z", label("com.example.z"));
  expect(await readLog({ label: "com.example.z" })).toMatchObject(unclear);
  expect(await readLog({ label: "gone" })).toMatchObject(unclear);
}, 60_000);
