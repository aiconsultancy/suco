import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addFor } from "./fixtures/add.ts";
import { fileChange } from "./fixtures/file-change.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const BACKUPS = "read-restic-backups";
const FIND = "find-restic-file";
const RESTORE = "restore-restic-file";
const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const home = mkdtempSync(join(tmpdir(), "suco-restic-"));
const bin = join(home, "bin");
const answers = join(home, "answers");
const files = join(home, "files");
const work = join(home, "work");
const env = {
  PATH: `${bin}:/usr/bin:/bin`,
  ANSWERS: answers,
  FILES: files,
  RESTIC_REPOSITORY: "rest:https://me:pw-of-nobody-1@backup.test/repo",
  RESTIC_PASSWORD: "pw-of-nobody-2",
  RESTIC_HOST: "web1",
};

/** For each command, files say what it prints and how it ends. The answers have the form of restic 0.20.0. */
const RESTIC = `#!/bin/sh
echo "$*" >>"$ANSWERS/log"
echo "$RESTIC_PASSWORD $RESTIC_HOST" >>"$ANSWERS/variables"
shift 3
name=$1
[ "$1" != cat ] || name=$3
if [ "$1" = restore ]; then
  case "$*" in
  *--dry-run*) name=plan ;;
  *) mkdir -m 700 "\${2#--target=}" && cp -R "$FILES/." "\${2#--target=}" && touch "$ANSWERS/copied" ;;
  esac
fi
[ ! -e "$ANSWERS/$name.slow" ] || exec sleep 20
cat "$ANSWERS/$name"
[ ! -e "$ANSWERS/$name.said" ] || cat "$ANSWERS/$name.said" >&2
[ ! -e "$ANSWERS/$name.code" ] || exit "$(cat "$ANSWERS/$name.code")"
`;
beforeAll(() => {
  mkdirSync(bin);
  writeFileSync(join(bin, "restic"), RESTIC, { mode: 0o755 });
  addFor(home, "restic");
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const answer = (files: Readonly<Record<string, unknown>>) => {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(
      join(answers, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
};
beforeEach(() => {
  rmSync(answers, { recursive: true, force: true });
  mkdirSync(answers);
  answer({ log: "", snapshots: [], list: "", find: [] });
  for (const folder of [files, work]) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder);
  }
});
const log = () => readFileSync(join(answers, "log"), "utf8").trim().split("\n");

const run = async (
  name: string,
  input: object = {},
  more: { speed?: number; suco?: typeof asProgram; env?: object } = {},
) => {
  const { suco, speed, env: other } = more;
  const { output, text } = await runAbility(
    name,
    input,
    {
      folder: home,
      env: { ...env, ...other },
      ...(speed === undefined ? {} : { speed }),
    },
    suco,
  );
  expect(text).not.toContain("pw-of-nobody");
  expect(log().join()).not.toContain("pw-of-nobody");
  return output;
};
const failure = (reason: string) => ({
  error: { _tag: "ResticFailed", reason: expect.stringContaining(reason) },
});

const HOUR = 3_600_000;
const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * HOUR).toISOString();
const snapshot = (id: string, hours: number, hostname: string, more = {}) => ({
  id,
  time: hoursAgo(hours),
  hostname,
  paths: ["/srv"],
  ...more,
});
const said = (message: string, more = {}) =>
  `${JSON.stringify({ message_type: "error", message, ...more })}\n`;

test("each host has its newest backup, its age, and the locks that are there", async () => {
  answer({
    snapshots: [
      snapshot("a0", 800, "db1", { paths: ["/etc", "/srv"] }),
      snapshot("aa", 700, "db1", { paths: ["/etc", "/srv"] }),
      snapshot("b0", 29, "web1"),
      snapshot("bb", 5, "web1", {
        summary: { files_new: 1, total_bytes_processed: 120 },
      }),
      // The clock of a computer can be a little ahead.
      snapshot("cc", -0.05, "clock"),
    ],
    list: "l1\nl2\nl3\n",
    l1: { time: hoursAgo(0.1), exclusive: false, hostname: "web1", pid: 7 },
    l2: { time: hoursAgo(9), exclusive: true, hostname: "db1", pid: 8 },
    l3: "",
    "l3.said": said("", { error: { message: "Load(<lock/l3>) failed" } }),
    "l3.code": "1",
  });
  const time = expect.any(String);
  expect(await run(BACKUPS, {}, { suco: asProgram })).toEqual({
    backups: [
      {
        host: "db1",
        paths: ["/etc", "/srv"],
        lastId: "aa",
        lastTime: time,
        ageHours: 700,
        overdue: true,
        sizeBytes: null,
      },
      {
        host: "web1",
        paths: ["/srv"],
        lastId: "bb",
        lastTime: time,
        ageHours: 5,
        overdue: false,
        sizeBytes: 120,
      },
      expect.objectContaining({ host: "clock", lastId: "cc" }),
    ],
    locks: [
      { host: "web1", time, exclusive: false, old: false },
      { host: "db1", time, exclusive: true, old: true },
    ],
    check: "not checked",
    problem: "Load(<lock/l3>) failed",
  });
  expect(log().slice(0, 2)).toEqual([
    "--json --quiet --no-lock snapshots --no-cache",
    "--json --quiet --no-lock list locks",
  ]);
  // With its host, restic would leave out all others.
  expect(readFileSync(join(answers, "variables"), "utf8")).toStartWith(
    "pw-of-nobody-2 \n",
  );
  expect(await run(BACKUPS, { maxAgeHours: 4 })).toMatchObject({
    backups: [{ overdue: true }, { overdue: true }, { overdue: false }],
  });
});

test("a snapshot from the future hides no old backup", async () => {
  answer({
    snapshots: [
      snapshot("aa", 700, "db1"),
      snapshot("bb", -9000, "db1"),
      snapshot("cc", -48, "new"),
    ],
  });
  expect(await run(BACKUPS)).toMatchObject({
    backups: [{ host: "db1", lastId: "aa", overdue: true }],
    problem: expect.stringMatching(
      /^The time of snapshot bb of db1 is in the future: 20.*\nThe time of snapshot cc of new is/u,
    ),
  });
});

test("what is missing in the list is a problem", async () => {
  expect(await run(BACKUPS)).toMatchObject({
    backups: [],
    problem: "There is no snapshot, so no backup",
  });
  const ignored = 'Ignoring "cc": failed to load snapshot cc: invalid data';
  answer({
    snapshots: [snapshot("aa", 5, "web1")],
    "snapshots.said": `${ignored}\n${ignored}\n`,
  });
  expect(await run(BACKUPS)).toMatchObject({
    backups: [{ overdue: false }],
    problem: ignored,
  });
  expect(await run(FIND, { pattern: "a" })).toMatchObject({
    searched: 1,
    problem: ignored,
  });
});

test("a check says only what it has seen", async () => {
  const summary = { message_type: "summary", num_errors: 0 };
  answer({ snapshots: [snapshot("aa", 5, "web1")], check: summary });
  expect(await run(BACKUPS, { check: "structure" })).toMatchObject({
    check: "all parts are there, but nobody read them",
    problem: null,
  });
  expect(log().at(-1)).toEndWith("--no-lock check");
  expect(await run(BACKUPS, { check: "data" })).toMatchObject({
    check: "all data can be read",
  });
  expect(log().at(-1)).toEndWith("--no-lock check --read-data");
  answer({
    "check.code": "1",
    "check.said": said("pack 3df9: does not exist\n") + said("Fatal: errors"),
  });
  expect(await run(BACKUPS, { check: "data" })).toMatchObject({
    backups: [{ host: "web1" }],
    check: "damaged",
    problem: "pack 3df9: does not exist\nFatal: errors",
  });
  // It did not come to its end.
  answer({ check: "", "check.said": said("Fatal: no space left") });
  expect(await run(BACKUPS, { check: "data" })).toMatchObject(
    failure("Fatal: no space left"),
  );
  // As version 0.17 does, which has no JSON for this.
  rmSync(join(answers, "check.said"));
  answer({ check: "no errors were found\n", "check.code": "0" });
  expect(await run(BACKUPS, { check: "structure" })).toMatchObject(
    failure("needs restic 0.18 or newer"),
  );
});

test("an error has the words of restic, and no secret", async () => {
  answer({ snapshots: "", "snapshots.code": "12" });
  for (const text of ["wrong password or no key found", "Load() failed"]) {
    answer({ "snapshots.said": said(`Fatal: ${text}`, { code: 12 }) });
    expect(await run(BACKUPS)).toMatchObject(failure(`Fatal: ${text}`));
    answer({ "snapshots.said": `Fatal: ${text}\n` });
    expect(await run(FIND, { pattern: "a" })).toMatchObject(
      failure(`Fatal: ${text}`),
    );
  }
  answer({
    "snapshots.said": `At ${env.RESTIC_REPOSITORY}, ${env.RESTIC_PASSWORD}, http://you:pw-of-nobody-3@a.test`,
  });
  expect(await run(BACKUPS)).toMatchObject(failure("me:<hidden>@backup.test"));
  rmSync(join(answers, "snapshots.said"));
  expect(await run(BACKUPS)).toMatchObject(failure("restic ended with 12"));
  answer({ "snapshots.slow": "" });
  expect(
    await run(BACKUPS, { timeoutSeconds: 60 }, { speed: 200 }),
  ).toMatchObject(failure("not ready in 60 seconds"));
  expect(await run(BACKUPS, {}, { env: { PATH: home } })).toMatchObject(
    failure("restic is not installed"),
  );
  expect(
    await run(BACKUPS, {}, { env: { RESTIC_REPOSITORY: undefined } }),
  ).toMatchObject({
    error: { _tag: "SecretMissing", secret: "RESTIC_REPOSITORY" },
  });
});

test("each version of a file is there one time", async () => {
  const [old, now] = [hoursAgo(90), hoursAgo(2)];
  const file = (mtime: string, size: number, more = {}) => ({
    path: "/srv/a.txt",
    type: "file",
    size,
    mtime,
    ctime: old,
    mode: 420,
    ...more,
  });
  const snapshots = [
    snapshot("s1", 96, "web1"),
    snapshot("s2", 72, "web1"),
    snapshot("s3", 48, "db1"),
    snapshot("s4", 24, "web1"),
    snapshot("s5", 1, "web1"),
    snapshot("s6", 0.9, "web1"),
    snapshot("s7", 0.8, "web1"),
  ];
  const folder = { path: "/srv/a.txt", type: "dir", mtime: old };
  const found = [
    { snapshot: "s1", hits: 1, matches: [file(old, 1)] },
    { snapshot: "s2", hits: 1, matches: [file(old, 1)] },
    { snapshot: "s3", hits: 1, matches: [file(old, 1)] },
    { snapshot: "s4", hits: 1, matches: [file(old, 1), folder] },
    { snapshot: "s5", hits: 1, matches: [file(now, 1), file(now, 2)] },
    // The same size and time, but somebody has changed what is in it, and then who may read it.
    { snapshot: "s6", hits: 1, matches: [file(now, 2, { ctime: now })] },
    {
      snapshot: "s7",
      hits: 1,
      matches: [file(now, 2, { ctime: now, mode: 384 })],
    },
  ];
  // Before a damaged tree, restic writes text.
  answer({
    snapshots,
    find: `Unable to load tree 39\n${JSON.stringify(found)}`,
  });
  const at = (index: number) => ({
    id: snapshots[index]?.id,
    time: snapshots[index]?.time,
  });
  const same = { host: "web1", path: "/srv/a.txt", type: "file", size: 1 };
  expect(await run(FIND, { pattern: "-a.txt", host: "web1" })).toEqual({
    searched: 7,
    versions: [
      { ...same, size: 2, changed: now, newest: at(6), oldest: at(6) },
      { ...same, size: 2, changed: now, newest: at(5), oldest: at(5) },
      { ...same, changed: now, newest: at(4), oldest: at(4) },
      { ...same, size: 2, changed: now, newest: at(4), oldest: at(4) },
      { ...same, changed: old, newest: at(3), oldest: at(0) },
      {
        ...same,
        type: "dir",
        size: null,
        changed: old,
        newest: at(3),
        oldest: at(3),
      },
      { ...same, host: "db1", changed: old, newest: at(2), oldest: at(2) },
    ],
    found: 7,
    more: false,
    problem: "Unable to load tree 39",
  });
  expect(log()).toEqual([
    "--json --quiet --no-lock snapshots --host=web1",
    "--json --quiet --no-lock find --host=web1 -- -a.txt",
  ]);

  const matches = Array.from({ length: 51 }, (_, size) => file(old, size));
  answer({ find: [{ snapshot: "s1", matches }] });
  expect(await run(FIND, { pattern: "*" })).toMatchObject({
    versions: { length: 50 },
    found: 51,
    more: true,
  });
  answer({ snapshots: [], find: [] });
  expect(await run(FIND, { pattern: "a", host: "gone" })).toMatchObject({
    searched: 0,
    found: 0,
  });
});

const FROM = { snapshot: "303d1e21", path: "/srv/a b/[a]*.txt" };
const summary = (total_files?: number, total_bytes?: number) => ({
  message_type: "summary",
  total_files,
  files_restored: total_files,
  total_bytes,
});

test("a file is restored into a new folder, by its exact name", async () => {
  writeFileSync(join(files, "[a]*.txt"), "it");
  answer({ plan: summary(1, 2), restore: summary(1, 2) });
  const place = join(work, "back");
  const restored = join(place, "[a]*.txt");
  const target = "work/../work/back/";
  expect(await run(RESTORE, { ...FROM, target }, { suco: asProgram })).toEqual({
    restored,
    bytes: 2,
    problem: null,
  });
  expect(readFileSync(restored, "utf8")).toBe("it");
  expect(statSync(place).mode & 0o777).toBe(0o700);
  expect(readdirSync(work)).toEqual(["back"]);
  const [plan = "", real, ...others] = log();
  expect(plan).toMatch(
    / restore --target=\S+\/work\/\.suco-restic-\w+\/draft /u,
  );
  expect(plan).toEndWith(
    String.raw`/draft --include=/\[a]\*.txt --dry-run 303d1e21:/srv/a b/`,
  );
  expect(real).toBe(plan.replace(" --dry-run", ""));
  expect(others).toEqual([]);

  mkdirSync(join(work, "empty"));
  answer({ "restore.said": "Warning: no owner\n" });
  expect(
    await run(RESTORE, { ...FROM, path: "/top", target: "work/empty" }),
  ).toMatchObject({ problem: "Warning: no owner" });
  expect(readdirSync(join(work, "empty"))).toEqual(["[a]*.txt"]);
  expect(log().at(-1)).toEndWith("--include=/top 303d1e21:/");
});

test("nothing that is there changes, and only what is asked for is restored", async () => {
  const refused = async (reason: string, input: object) => {
    const before = readdirSync(work, { recursive: true });
    answer({ log: "" });
    const target = "work/new";
    expect(await run(RESTORE, { ...FROM, target, ...input })).toMatchObject(
      failure(reason),
    );
    expect(readdirSync(work, { recursive: true })).toEqual(before);
    return log().filter((line) => line !== "").length;
  };
  answer({ plan: summary(1, 2_000_000_000), restore: summary(1, 2) });
  mkdirSync(join(work, "full", "old"), { recursive: true });
  mkdirSync(join(work, "real"));
  symlinkSync("real", join(work, "link"));
  writeFileSync(join(work, "file"), "old");
  // It does not even ask restic.
  expect(await refused("is not empty", { target: "work/full" })).toBe(0);
  expect(await refused("NotFound", { target: "work/no/new" })).toBe(0);
  expect(await refused("2000000000 bytes, more than maxBytes", {})).toBe(1);
  answer({ plan: summary(1, 2) });
  expect(await refused("2 bytes", { maxBytes: 1 })).toBe(1);
  await refused("not a new or empty folder", { target: "work/link/" });
  await refused("not a new or empty folder", { target: "work/file" });
  answer({ plan: summary() });
  expect(await refused("There is no /srv/a b/[a]*.txt in it", {})).toBe(1);

  answer({ log: "" });
  for (const input of [
    { path: "/" },
    { path: "/srv/" },
    { path: "/srv/.." },
    { path: "/srv/." },
    { path: "srv/a" },
    { snapshot: "latest" },
  ]) {
    expect(
      await run(RESTORE, { ...FROM, target: "work/new", ...input }),
    ).toMatchObject({ _tag: "InvalidAbilityInput" });
  }
  expect(log()).toEqual([""]);
});

test("nothing stays of a restore that fails or is stopped", async () => {
  mkdirSync(join(files, "only-read"));
  writeFileSync(join(files, "only-read", "a"), "half");
  chmodSync(join(files, "only-read"), 0o555);
  answer({
    plan: summary(1, 2),
    restore: summary(1, 2),
    "restore.code": "1",
    "restore.said": said("", {
      error: { message: "no space left on device" },
      item: "/a",
    }),
  });
  const input = { ...FROM, target: "work/new" };
  expect(await run(RESTORE, input)).toMatchObject(
    failure("/a: no space left on device"),
  );
  expect(readdirSync(work)).toEqual([]);

  answer({ "restore.slow": "" });
  expect(await run(RESTORE, input, { speed: 200 })).toMatchObject(
    failure("not ready in 300 seconds"),
  );
  expect(readdirSync(work)).toEqual([]);

  rmSync(join(answers, "copied"), { force: true });
  const suco = Bun.spawn(
    [process.execPath, MAIN, "run", RESTORE, "--input", JSON.stringify(input)],
    {
      cwd: home,
      env: { ...env, HOME: home, SUCO_DATA: "memory" },
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  const isThere = () =>
    readdirSync(work).some((name) =>
      existsSync(join(work, name, "draft", "only-read", "a")),
    );
  await fileChange(
    answers,
    () => existsSync(join(answers, "copied")),
    suco.exited,
  );
  expect(isThere()).toBe(true);
  suco.kill("SIGTERM");
  await suco.exited;
  expect(readdirSync(work)).toEqual([]);
  chmodSync(join(files, "only-read"), 0o755);
});
