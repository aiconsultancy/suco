import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { git } from "../packages/library/tests/fixtures/own-abilities.ts";
import { affectedBy, setsIn } from "../tools/check/affected.ts";
import { ALL, BEFORE, findSlow, type Run } from "../tools/check/times.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const TESTS = await Promise.all(
  Array.from(
    new Bun.Glob("{tests,packages,providers}/**/*.test.ts").scanSync(ROOT),
    async (file) => ({
      file,
      sets: setsIn(await Bun.file(ROOT + file).text()),
    }),
  ),
);
const of = (...changed: ReadonlyArray<string>) => affectedBy(changed, TESTS);
/** They read all documentation and all sets. */
const GENERAL = [
  "tests/comments.test.ts",
  "tests/descriptions.test.ts",
  "tests/docs-site.test.ts",
  "tests/docs.test.ts",
];

test("the sets of a test are those that it adds or imports", () => {
  expect(
    setsIn(`import { a } from "../abilities/git/_git/index.ts";
      import { b } from "../../../abilities/linear/b/run.ts";
      import { c } from "../.agents/abilities/check-docs/run.ts";
      addFor(home, "ssh"); addFor(\n home,\n "pdf",\n);`),
  ).toEqual(["git", "linear", "ssh", "pdf"]);
});

test("a commit runs the tests that it can break", () => {
  const forDocs = of("docs/git.md", "README.md");
  expect(forDocs).toEqual(expect.arrayContaining(GENERAL));
  expect(forDocs).not.toContain("tests/git.test.ts");
  expect(forDocs.filter((file) => !file.startsWith("tests/"))).toEqual([]);

  const forGit = of("abilities/git/_git/index.ts");
  expect(forGit).toEqual(
    expect.arrayContaining([
      ...GENERAL,
      "tests/git.test.ts",
      "tests/compare-command-output.test.ts",
    ]),
  );
  expect(forGit).not.toContain("tests/linux.test.ts");
  // The tests of a package can use a set too.
  expect(of("abilities/linear/_linear/index.ts")).toContain(
    "packages/cli/tests/secrets-file.test.ts",
  );
  expect(of("tests/linux.test.ts")).toContain("tests/linux.test.ts");
  // Everything uses these.
  for (const file of [
    "packages/core/src/http/index.ts",
    ".agents/abilities/check-docs/run.ts",
    "tests/fixtures/add.ts",
    "bun.lock",
    "tools/check/main.ts",
  ]) {
    expect(of("docs/git.md", file)).toHaveLength(TESTS.length);
  }
});

const FILE = "a.test.ts";
const run = (seconds: number, all = 60): Run => ({
  [ALL]: all,
  [FILE]: seconds,
});
const USUAL = Array.from({ length: BEFORE - 1 }, () => run(5));
/** What is slow in `now`, if the file needs `alone` seconds without the others. */
const slow = (now: Run, before: ReadonlyArray<Run>, alone = 5) =>
  Effect.runSync(
    findSlow(now, before, (file) => {
      expect(file).toBe(FILE);
      return Effect.succeed(run(alone));
    }),
  );

test("one slow run is an anomaly, and two are not", () => {
  expect(slow(run(90), [run(5), ...USUAL])).toEqual([]);
  expect(slow(run(31), [run(90), ...USUAL])).toEqual([
    expect.stringMatching(/^a\.test\.ts: 31\.0 s, .* The limit is 30 s\./u),
  ]);
  // The change that makes it fast again can pass.
  expect(slow(run(5), [run(90), run(90), ...USUAL], 90)).toEqual([]);
  // Nobody has to wait for a history.
  expect(slow(run(90), [], 31)).toHaveLength(1);
  expect(slow(run(90), [])).toEqual([]);
});

test("all tests together have a limit too, but do not run again", () => {
  expect(slow(run(5, 181), USUAL)).toEqual([]);
  expect(slow(run(5, 181), [run(5, 200), ...USUAL])).toEqual([
    expect.stringMatching(/^All tests: 181\.0 s, .* The limit is 180 s\./u),
  ]);
});

test("a commit passes only with what is in it, and the checks work without Suco", async () => {
  const folder = mkdtempSync(join(tmpdir(), "suco-check-"));
  const write = (files: Readonly<Record<string, string>>) =>
    Promise.all(
      Object.entries(files).map(([file, text]) =>
        Bun.write(join(folder, file), text),
      ),
    );
  const check = () => {
    const { stdout, stderr, exitCode } = Bun.spawnSync(
      [process.execPath, `${ROOT}tools/check/main.ts`, "--affected"],
      { cwd: folder, env: { PATH: process.env["PATH"], HOME: folder } },
    );
    return { exitCode, text: `${String(stdout)}${String(stderr)}` };
  };
  const typecheck = "node_modules/.bin/effect-tsgo";
  const good = "export const a = 1;";
  await write({
    ".gitignore": "node_modules/\n.bun/\n",
    "package.json": '{ "scripts": { "lint": "bun lint.ts" } }',
    "lint.ts": "",
    "plugins/build.ts": "",
    "a.ts": good,
    "tests/a.test.ts": `import { expect, test } from "bun:test";
      import { a } from "../a.ts";
      test("a", () => { expect(a).toBe(1); });`,
    [typecheck]: "#!/bin/sh\n",
  });
  chmodSync(join(folder, typecheck), 0o755);
  git(folder, "init", "-q");
  git(folder, "add", ".");
  git(folder, "commit", "-qm", "x");
  expect(check()).toMatchObject({ exitCode: 0 });
  expect(check().text).toBe("Exactly these files passed before.\n");

  await write({ "a.ts": "export const a = 2;" });
  git(folder, "add", ".");
  await write({ "a.ts": `${good} // Repaired.`, "new.ts": "" });
  expect(check()).toMatchObject({
    exitCode: 0,
    text: expect.stringContaining(
      "Not in Git, but the checks use them: new.ts",
    ),
  });
  // As the hook does, which sees only what is staged.
  git(folder, "checkout", "-q", "--", "a.ts");
  expect(check()).toMatchObject({
    exitCode: 1,
    text: expect.stringContaining("Tests: exit code 1"),
  });

  // Bun ends with 0 in both cases, and has not run the test that fails.
  const broken = 'test("b", () => { throw new Error("broken"); });';
  const start = 'import { test } from "bun:test";';
  for (const [first, reason] of [
    ['test.only("a", () => {});', ".only is disabled"],
    ['test("a", () => { process.exit(0); });', "did not finish"],
  ] as const) {
    await write({ "a.ts": good, "tests/a.test.ts": start + first + broken });
    expect(check()).toMatchObject({
      exitCode: 1,
      text: expect.stringContaining(reason),
    });
  }
  git(folder, "checkout", "-q", "HEAD", "--", "tests");
  // By itself, Git puts such names in quotes.
  await write({ " größe\t1 a.test.ts": `${start} test("b", () => {});` });
  expect(check()).toMatchObject({
    exitCode: 0,
    text: expect.stringContaining("2 of 2 files of tests"),
  });

  // Nobody knows which form of a file passed if it changed during the checks.
  await write({
    "a.ts": good,
    "lint.ts": 'await Bun.write("new.ts", "export {};");',
  });
  expect(check()).toMatchObject({ exitCode: 0 });
  await write({ "new.ts": "" });
  expect(check().text).toContain("files of tests");

  await write({
    "lint.ts": 'throw new Error("wrong style");',
    [typecheck]: "#!/bin/sh\necho wrong type\nexit 2\n",
  });
  const { exitCode, text } = check();
  expect(exitCode).toBe(1);
  expect(text).toContain("Typecheck: exit code 2\nwrong type\nLint: ");
  expect(text).toContain("wrong style");
  rmSync(folder, { recursive: true, force: true });
}, 60_000);
