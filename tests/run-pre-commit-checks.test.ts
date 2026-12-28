import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "../packages/library/tests/fixtures/own-abilities.ts";
import { addFor } from "./fixtures/add.ts";
import { runAbility } from "./fixtures/run.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "suco-checks-")));
beforeAll(() => {
  addFor(home, "git");
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

/** A repository with `a.txt` in its last commit, another text of it staged, and the file of a tool. */
const makeRepository = (config?: string) => {
  const folder = mkdtempSync(join(home, "project-"));
  const programs = mkdtempSync(join(home, "programs-"));
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    writeFileSync(join(folder, file), text, { mode: 0o755 });
  };
  git(folder, "init", "-q");
  write("a.txt", "old\n");
  if (config !== undefined) {
    write(config, "");
  }
  git(folder, "add", ".");
  git(folder, "commit", "-qm", "first");
  write("a.txt", "staged\n");
  git(folder, "add", ".");
  return {
    folder,
    write,
    /** A false tool, which does `work`, prints this, and ends with this exit code. */
    install: (
      place: string,
      { text = "", exitCode = 0, work = "" }: Partial<Printed>,
    ) => {
      writeFileSync(
        place.includes("/") ? join(folder, place) : join(programs, place),
        `#!/bin/sh
echo "$*" "$LEFTHOOK_OUTPUT" >"${programs}/arguments"
${work}
cat <<'END'
${text}
END
exit ${exitCode}
`,
        { mode: 0o755 },
      );
    },
    argumentsOfTool: () =>
      readFileSync(join(programs, "arguments"), "utf8").trim(),
    check: async (
      input: object = {},
      env: Record<string, string> = {},
      speed = 1,
    ) => {
      const { output } = await runAbility(
        "run-pre-commit-checks",
        { folder, ...input },
        {
          folder: home,
          env: { PATH: `${programs}:/usr/bin:/bin`, ...env },
          speed,
        },
      );
      return output;
    },
  };
};
interface Printed {
  readonly text: string;
  readonly exitCode: number;
  readonly work: string;
}
const notRun = (reason: string) => ({
  error: { _tag: "ChecksNotRun", reason: expect.stringContaining(reason) },
});

/** From prek 0.6.2, with a group of checks that run at the same time. */
const PREK = `Unstaged changes detected. Temporarily saving them to \`/tmp/1.patch\`
Types....................................................................Passed
- hook id: types
- duration: 62.00s

  noise of a check that passes
  Files were modified by following hooks.................................Failed
    ┌ Format the code....................................................Passed
    │ - hook id: format
    │ - duration: 0.02s
    └ Lint...............................................................Failed
    │ - hook id: lint
    │ - duration: 0.30s
    │ - exit code: 1
    │
    │ \u001B[31ma.txt:1 wrong name\u001B[0m
    │
    │   help: rename it........Passed
Check JSON...........................................(no files to check)Skipped`;

test("each check of prek has its time, and a failed one its output", async () => {
  const { check, install, argumentsOfTool } = makeRepository(
    ".pre-commit-config.yaml",
  );
  // It also stages its change, as lint-staged does.
  const work = "echo fixed >a.txt; git add a.txt; echo new >'ä b'";
  install("prek", { text: PREK, exitCode: 1, work });
  install("pre-commit", { text: "never" });
  const result = await check();
  expect(result).toEqual({
    passed: false,
    tool: "prek",
    seconds: expect.any(Number),
    checks: [
      { name: "Types", status: "passed", seconds: 62 },
      {
        name: "Files were modified by following hooks",
        status: "failed",
      },
      { name: "Format the code", status: "passed", seconds: 0.02 },
      {
        name: "Lint",
        status: "failed",
        seconds: 0.3,
        output: expect.stringMatching(
          /exit code: 1[^]* a\.txt:1 wrong name\n[^]*rename it\.{8}Passed$/u,
        ),
      },
      { name: "Check JSON", status: "skipped" },
    ],
    changedFiles: ["a.txt", "ä b"],
    moreChangedFiles: 0,
  });
  expect(argumentsOfTool()).toStartWith("run --color=never --verbose");
});

test("pre-commit runs if prek is not installed, and can check all files", async () => {
  const { check, install, argumentsOfTool } = makeRepository(
    ".pre-commit-config.yaml",
  );
  expect(await check()).toMatchObject(
    notRun("Not installed: prek or pre-commit"),
  );
  const long = "x".repeat(5000);
  const line = `Lint${".".repeat(69)}Failed`;
  install("pre-commit", { text: `${line}\n${long} last`, exitCode: 1 });
  expect(await check({ allFiles: true })).toMatchObject({
    passed: false,
    tool: "pre-commit",
    checks: [{ name: "Lint", output: `… ${"x".repeat(2995)} last` }],
  });
  expect(argumentsOfTool()).toContain("--verbose --all-files");
});

test("the exit code says if it passed, also with a text in another form", async () => {
  const { check, install, write, argumentsOfTool } = makeRepository(
    ".config/lefthook.yml",
  );
  write(".gitignore", "node_modules");
  write("node_modules/.bin/lefthook", "");
  // From lefthook 2.3.3, and then from 1.13.6.
  const passed = "✓ 2 passed · 1.11s\n  ✓ format  · 4ms\n  ✓ types   · 1.10s";
  install("node_modules/.bin/lefthook", { text: passed });
  expect(await check()).toMatchObject({
    passed: true,
    tool: "lefthook",
    checks: [{ name: "lefthook", status: "passed", output: passed }],
    changedFiles: [],
  });
  expect(argumentsOfTool()).toBe(
    "run pre-commit --no-tty --no-auto-install summary,failure,success,skips",
  );
  const failed = "wrong name\nexit status 1summary:\n🥊 lint (0.30 seconds)";
  install("lefthook", { text: failed, exitCode: 1 });
  expect(await check()).toMatchObject({
    passed: false,
    checks: [{ name: "lefthook", status: "failed", output: failed }],
  });
  // A formatter ends with 0, but the checks before it saw the old text.
  install("lefthook", { text: passed, work: "echo fixed >a.txt" });
  expect(await check()).toMatchObject({
    passed: false,
    checks: [{ status: "passed" }],
    changedFiles: ["a.txt"],
  });
  // It has only a hook for a push.
  install("lefthook", {});
  expect(await check()).toMatchObject(notRun("no check for a commit"));
});

test("an error of the tool itself is never lost", async () => {
  const { check, install } = makeRepository("prek.toml");
  const line = `Lint${".".repeat(69)}Passed`;
  install("prek", { text: `${line}\nerror: no space left`, exitCode: 2 });
  expect(await check()).toMatchObject({
    passed: false,
    checks: [
      { name: "Lint", status: "passed" },
      {
        name: "prek",
        status: "failed",
        output: expect.stringContaining("no space left"),
      },
    ],
  });
});

test("a Git hook is one check, and nothing to run is an error", async () => {
  const { check, folder, write } = makeRepository();
  expect(await check()).toMatchObject(notRun("no pre-commit hook"));
  write(".git/hooks/pre-commit", "#!/bin/sh\ncat a.txt");
  // As in the hook of another repository.
  const env = {
    GIT_DIR: "/nowhere",
    GIT_INDEX_FILE: "/nowhere/index",
    GIT_COMMON_DIR: "/nowhere",
    GIT_OBJECT_DIRECTORY: "/nowhere/objects",
  };
  expect(await check({}, env)).toMatchObject({
    passed: true,
    tool: "git-hook",
    checks: [{ name: "git-hook", status: "passed", output: "staged" }],
  });
  expect(await check({ allFiles: true })).toMatchObject(notRun("no file of"));

  // Husky has its hooks in another folder.
  write(".husky/_/pre-commit", "#!/bin/sh\nrm a.txt; echo bad >&2; exit 1");
  git(folder, "config", "core.hooksPath", ".husky/_");
  expect(await check()).toMatchObject({
    passed: false,
    checks: [{ name: "git-hook", status: "failed", output: "bad" }],
    changedFiles: ["a.txt"],
  });
  git(folder, "reset", "-q", "--hard");
  expect(await check()).toMatchObject(notRun("Nothing is staged"));
});

test("other changes in a file are a change too, and so is only to stage them", async () => {
  const { check, folder, write } = makeRepository();
  write("a.txt", "not staged\n");
  write(".git/hooks/pre-commit", "#!/bin/sh\ntrue");
  expect(await check()).toMatchObject({ passed: true, changedFiles: [] });
  for (const work of ["echo more >>a.txt", "git add -u"]) {
    write(".git/hooks/pre-commit", `#!/bin/sh\n${work}`);
    expect(await check()).toMatchObject({
      passed: false,
      checks: [{ status: "passed" }],
      changedFiles: ["a.txt"],
    });
  }

  // A link to another file with the same text is another link.
  write("b.txt", "same\n");
  write("c.txt", "same\n");
  symlinkSync("b.txt", join(folder, "link"));
  write(".git/hooks/pre-commit", "#!/bin/sh\nln -sf c.txt link");
  expect(await check()).toMatchObject({
    passed: false,
    changedFiles: ["link"],
  });
});

test("after the time limit, a tool can put back what is not staged", async () => {
  const { check, folder, install, write } = makeRepository("prek.toml");
  const read = (file: string) => readFileSync(join(folder, file), "utf8");
  write("a.txt", "not staged\n");
  const start =
    "cp a.txt .git/kept; echo staged >a.txt; echo yes >.git/started";
  const wait = "while true; do sleep 0.1; done";
  // As pre-commit with many files does. After SIGTERM it puts nothing back.
  const work = `stop() { [ "$asked" ] && cp .git/kept a.txt && exit 130; asked=1; }
trap stop INT; ${start}; ${wait}`;
  install("prek", { work });
  const late = { timeoutSeconds: 10 };
  expect(await check(late, {}, 20)).toMatchObject({
    error: { _tag: "ChecksNotRun", reason: "Not ready after 10 seconds" },
  });
  expect(read(".git/started")).toBe("yes\n");
  expect(read("a.txt")).toBe("not staged\n");

  // One that puts nothing back.
  const said = "[INFO] Stashing unstaged files to /my cache/patch17-42.";
  install("prek", { work: `echo "${said}"; ${start}; ${wait}` });
  const lost = await check(late, {}, 20);
  expect(lost).toMatchObject(notRun("not as before: a.txt. If changes"));
  expect(lost).toMatchObject(notRun("git apply '/my cache/patch17-42'"));

  // One that something else stops, such as a computer without memory.
  write("a.txt", "not staged\n");
  install("prek", { work: `echo "${said}"; ${start}; kill -TERM $$` });
  const killed = await check();
  expect(killed).toMatchObject(notRun("not as before: a.txt. If changes"));
  expect(killed).toMatchObject(notRun("git apply '/my cache/patch17-42'"));
  expect(killed).toMatchObject(notRun("Something stopped prek"));
}, 20_000);
