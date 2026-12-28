import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "../packages/library/tests/fixtures/own-abilities.ts";
import { addFor } from "./fixtures/add.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "suco-secrets-")));
beforeAll(() => {
  addFor(home, "leaked-secrets");
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

/** A new key of nobody each time, so that none is in this file. */
const makeKey = () =>
  `ghp${"_"}${Buffer.from(crypto.getRandomValues(new Uint8Array(60)))
    .toString("base64")
    .replaceAll(/[^A-Za-z\d]/gu, "")
    .slice(0, 36)}`;
const [KEY, OTHER, THIRD] = [makeKey(), makeKey(), makeKey()];

const write = (folder: string, file: string, text: string) => {
  mkdirSync(dirname(join(folder, file)), { recursive: true });
  writeFileSync(join(folder, file), text);
};
const makeRepository = () => {
  const folder = mkdtempSync(join(home, "project-"));
  git(folder, "init", "-q");
  /** Each on another day of January, because gitleaks gives them in any order. */
  const commit = (file: string, text: string, day = 1) => {
    write(folder, file, text);
    git(folder, "add", ".");
    const date = `--date=2026-01-0${day}T00:00:00Z`;
    git(folder, "commit", "-qm", `Add ${text}`, date);
    return git(folder, "rev-parse", "HEAD");
  };
  commit("start.txt", "start");
  return { folder, commit };
};

/** Settings of a user that change what Git prints, so that gitleaks finds nothing, or no commit and no date. */
const SETTINGS = `[color]
ui = always
[log]
date = relative
abbrevCommit = true
showRoot = false
[diff]
dstPrefix = x/y/
orderFile = /nowhere
interHunkContext = 9
[core]
bigFileThreshold = 1
attributesFile = ${home}/attributes
`;
beforeAll(() => {
  write(home, "settings", SETTINGS);
  write(home, "attributes", "*.txt binary");
});

/** No answer and no error has a secret. */
const runWith = async (
  programs: string,
  name: string,
  input: object,
  how?: typeof asProgram,
  speed = 1,
) => {
  const { output, text } = await runAbility(
    name,
    input,
    {
      folder: home,
      speed,
      env: {
        PATH: `${programs}:/usr/bin:/bin`,
        // As in a Git hook, and with rules of the user.
        GIT_DIR: "/nowhere",
        GIT_CONFIG_GLOBAL: join(home, "settings"),
        GIT_DIFF_OPTS: "-u9",
        GITLEAKS_CONFIG: "/nowhere",
      },
    },
    how,
  );
  for (const key of [KEY, OTHER, THIRD]) {
    expect(text).not.toContain(key.slice(4));
  }
  return output;
};
const FILES = "find-secrets-in-files";
const HISTORY = "find-secrets-in-git-history";
const failure = (reason: string) => ({
  error: { _tag: "ScanFailed", reason: expect.stringContaining(reason) },
});

/** The program of mise, which this repository needs for its own hook. */
const REAL = dirname(Bun.which("gitleaks") ?? "/none/gitleaks");
const hasReal =
  Bun.spawnSync(["sh", "-c", "gitleaks version"], {
    env: { PATH: `${REAL}:/usr/bin:/bin`, HOME: home },
  }).exitCode === 0;
const real = (name: string, input: object, how?: typeof asProgram) =>
  runWith(REAL, name, input, how);

test.skipIf(!hasReal)(
  "a staged key, also in the name of its file",
  async () => {
    const { folder, commit } = makeRepository();
    const name = `sub/ä ${KEY}.txt`;
    commit(name, "1\n2\n3\n4\n5\n");
    expect(await real(FILES, { folder, staged: true })).toMatchObject(
      failure("Nothing is staged"),
    );
    write(folder, name, `one\n2\n3\n4\ntoken = ${KEY}\n`);
    git(folder, "add", ".");
    write(folder, "later.txt", `token = ${OTHER}\n`);
    // Git would show what this program prints, and not the file.
    git(folder, "config", "diff.other.textconv", `touch ${home}/ran; true`);
    write(folder, ".git/info/attributes", "*.txt diff=other");
    // With this, Git puts a part of each index that it writes into the repository, also of a copy.
    git(folder, "config", "core.splitIndex", "true");
    // A warning of Git would stop gitleaks, which then finds nothing.
    git(folder, "config", "core.fsmonitor", "echo warning >&2; false");
    const files = () => readdirSync(join(folder, ".git")).toSorted();
    const before = files();
    const input = { folder: join(folder, "sub"), staged: true };
    expect(await real(FILES, input, asProgram)).toEqual({
      folder,
      secrets: [
        {
          rule: "github-pat",
          file: "sub/ä <key>.txt",
          line: 5,
          ignored: false,
        },
      ],
      found: 1,
      notSeen: [],
    });
    expect(existsSync(join(home, "ran"))).toBe(false);
    expect(files()).toEqual(before);
    // The commits for gitleaks are not in the repository.
    git(folder, "config", "core.fsmonitor", "false");
    expect(git(folder, "fsck", "--unreachable", "--no-reflogs")).toBe("");
  },
);

test.skipIf(!hasReal)(
  "files that Git ignores, and what nobody saw",
  async () => {
    const { folder } = makeRepository();
    write(folder, ".gitignore", ".env");
    write(folder, ".env", `KEY=${KEY}`);
    write(folder, "allowed.txt", `${OTHER} # gitleaks:allow`);
    write(folder, "closed.txt", THIRD);
    chmodSync(join(folder, "closed.txt"), 0);
    expect(await real(FILES, { folder })).toEqual({
      folder,
      secrets: [{ rule: "github-pat", file: ".env", line: 1, ignored: true }],
      found: 1,
      notSeen: [
        "Skipped file: permission denied path=closed.txt",
        "Secrets that .gitleaks.toml or a comment gitleaks:allow hides: 1",
      ],
    });
    write(folder, ".gitleaks.toml", '[allowlist]\npaths = [".*"]');
    write(folder, ".gitleaksignore", "a.txt:github-pat:1");
    expect(await real(FILES, { folder })).toMatchObject({
      secrets: [],
      notSeen: [
        expect.any(String),
        expect.stringContaining("gitleaks:allow hides: 2"),
        "The secrets that .gitleaksignore names",
      ],
    });
  },
);

test.skipIf(!hasReal)(
  "a secret in the name of a folder or a rule, or in rules that are wrong",
  async () => {
    const folder = mkdtempSync(join(home, `my horse staple ${KEY}-`));
    write(folder, "a.txt", "is horse staple");
    const rule = `[[rules]]\nid = "no horse staple"\nregex = 'horse staple'`;
    write(folder, ".gitleaks.toml", rule);
    expect(await real(FILES, { folder })).toMatchObject({
      folder: expect.stringContaining("/my <key> <key>"),
      secrets: [{ rule: "no <key>", file: "a.txt" }],
    });
    write(folder, ".gitleaks.toml", "horse staple = [");
    const wrong = await real(FILES, { folder });
    expect(wrong).toMatchObject(failure("look if it is right"));
    expect(wrong).toMatchObject({
      error: { folder: expect.not.stringContaining(KEY) },
    });
  },
);

test.skipIf(!hasReal)(
  "each secret of the history one time, and where it is now",
  async () => {
    const { folder, commit } = makeRepository();
    const first = commit("a.txt", KEY, 2);
    // Another key in the same file, and the same key in another one.
    const second = commit("a.txt", OTHER, 3);
    commit("other.txt", KEY, 4);
    // This adds nothing.
    git(folder, "mv", "other.txt", "moved.txt");
    git(folder, "commit", "-qm", "Move it");
    git(folder, "rm", "-q", "moved.txt");
    git(folder, "commit", "-qm", "Remove it");
    write(folder, "sub/.env", KEY);
    const place = { rule: "github-pat", file: "a.txt", line: 1 };
    const result = await real(HISTORY, { folder: join(folder, "sub") });
    expect(result).toEqual({
      folder,
      secrets: expect.arrayContaining([
        {
          ...place,
          commit: first,
          date: "2026-01-02T00:00:00Z",
          times: 2,
          nowIn: ["sub/.env"],
        },
        {
          ...place,
          commit: second,
          date: "2026-01-03T00:00:00Z",
          times: 1,
          nowIn: ["a.txt"],
        },
      ]),
      found: 2,
      notSeen: [],
    });

    const shallow = join(home, "shallow");
    git(home, "clone", "-q", "--depth=1", `file://${folder}`, shallow);
    expect(await real(HISTORY, { folder: shallow })).toMatchObject({
      found: 1,
      notSeen: [expect.stringContaining("this clone is shallow")],
    });

    // gitleaks ends with 0 and an empty report here.
    const blob = git(folder, "rev-parse", `${first}:a.txt`);
    rmSync(join(folder, ".git/objects", blob.slice(0, 2), blob.slice(2)));
    expect(await real(HISTORY, { folder })).toMatchObject(
      failure("unable to read"),
    );
  },
);

/** A false gitleaks: its reports for `git` and `dir`, its log, its exit code, and what it does first. */
const makeFake = (
  texts: Readonly<Partial<Record<"git" | "dir" | "log" | "work", string>>>,
  exitCode = 0,
) => {
  const programs = mkdtempSync(join(home, "programs-"));
  const { git: history = "[]", dir = "[]", log = "", work = "" } = texts;
  write(programs, "git-report", history);
  write(programs, "dir-report", dir);
  write(programs, "log", log);
  writeFileSync(
    join(programs, "gitleaks"),
    `#!/bin/sh
echo "$*" >>"${programs}/arguments"
${work}
cat "${programs}/log" >&2
case " $* " in
  *" dir "*) cat "${programs}/dir-report" ;;
  *)
    # The last commit, which has the test key.
    all="$*"
    last="\${all##* --all }"
    sed "s/LAST/\${last%% *}/" "${programs}/git-report"
    ;;
esac
exit ${exitCode}
`,
    { mode: 0o755 },
  );
  return programs;
};
const findingsOf = (count: number, more: object = {}) =>
  Array.from({ length: count }, (_, i) => ({
    RuleID: "generic-api-key",
    StartLine: i,
    Match: `key = ${KEY}`,
    Secret: `${KEY}${i}`,
    File: `file-${i}.txt`,
    Commit: "",
    Email: "private@example.com",
    Date: "0001-01-01T00:00:00Z",
    Message: KEY,
    ...more,
  }));
const reportOf = (...given: Parameters<typeof findingsOf>) =>
  JSON.stringify(findingsOf(...given));

test("a scan without an end is an error, whatever the exit code is", async () => {
  const folder = mkdtempSync(join(home, "plain-"));
  const check = (programs: string, input: object = {}, speed = 1) =>
    runWith(programs, FILES, { folder, ...input }, undefined, speed);
  const log = `7:21PM ERR [git] fatal: bad object ${KEY}\n`;
  expect(await check(makeFake({ log }))).toMatchObject(
    failure("fatal: bad object <key>"),
  );
  expect(
    await check(makeFake({ log: `7:21PM FTL bad line: ${KEY}\n` }, 1)),
  ).toMatchObject(failure("gitleaks stopped with the exit code 1."));
  expect(await check(makeFake({}, 126))).toMatchObject(
    failure("gitleaks 8.27 or newer"),
  );
  expect(await check(makeFake({ dir: `{"Secret":"${KEY}"}` }))).toMatchObject(
    failure("Nobody can read its report"),
  );
  expect(await check("/none")).toMatchObject(
    failure("gitleaks 8.27 or newer is not installed"),
  );
  const good = makeFake({});
  expect(await check(good, { folder: `${folder}/gone` })).toMatchObject(
    failure("no such folder"),
  );
  expect(await check(good, { staged: true })).toMatchObject(
    failure("not a git repository"),
  );
  expect(await runWith(good, HISTORY, { folder })).toMatchObject(
    failure("not a git repository"),
  );
  expect(
    await check(makeFake({ work: "sleep 30" }), { timeoutSeconds: 1 }, 10),
  ).toMatchObject(failure("Not ready after 1 seconds"));
});

test("a secret that only gitleaks knows stays out of the name too", async () => {
  const found = { Secret: "horse staple", File: "my horse staple.txt" };
  const programs = makeFake({ dir: reportOf(1, found) }, 2);
  expect(await runWith(programs, FILES, { folder: home })).toMatchObject({
    secrets: [{ file: "my <key>.txt" }],
  });
});

test("an answer has at most 100, and says how many there are", async () => {
  const skipped = Array.from(
    { length: 102 },
    (_, i) => `7:21PM WRN skipping file: too large path=${i}\n`,
  );
  const programs = makeFake(
    {
      git: JSON.stringify([
        ...findingsOf(101),
        ...findingsOf(1, { Commit: "LAST" }),
      ]),
      dir: reportOf(101),
      log: skipped.join(""),
    },
    2,
  );
  const { folder } = makeRepository();
  const some = { length: 100 };
  expect(await runWith(programs, FILES, { folder })).toMatchObject({
    secrets: some,
    found: 101,
    notSeen: {
      length: 101,
      0: "Skipped file: too large path=0",
      100: "2 more files",
    },
  });
  expect(await runWith(programs, HISTORY, { folder })).toMatchObject({
    secrets: { ...some, 0: { times: 1, nowIn: ["file-0.txt"] } },
    found: 101,
  });
  const used = readFileSync(join(programs, "arguments"), "utf8");
  // With this, an old version stops before it writes a report into a file.
  expect(used).toStartWith("--max-archive-depth 0 ");

  // gitleaks ends with 0 too if it stops at a line of Git that it does not know.
  const blind = makeFake({ git: reportOf(1) }, 2);
  expect(await runWith(blind, HISTORY, { folder })).toMatchObject(
    failure("it did not read all of them"),
  );
});
