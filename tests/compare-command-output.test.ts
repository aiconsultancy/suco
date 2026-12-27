import { afterAll, beforeAll, expect, test } from "bun:test";
import {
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
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { CompareCommandOutput } from "../abilities/git/compare-command-output/contract.ts";
import { git } from "../packages/library/tests/fixtures/own-abilities.ts";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(CompareCommandOutput.contract.output),
);
const home = realpathSync(mkdtempSync(join(tmpdir(), "suco-compare-")));
beforeAll(() => {
  addFor(home, "git");
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const commit = (folder: string, text: string) => {
  writeFileSync(join(folder, "a.txt"), text);
  git(folder, "add", ".");
  git(folder, "commit", "-qm", text);
  return git(folder, "rev-parse", "HEAD");
};
/** What must stay as it is. */
const stateOf = (folder: string) => [
  readFileSync(join(folder, ".git/index"), "base64"),
  git(folder, "for-each-ref"),
  git(folder, "stash", "list"),
  git(folder, "worktree", "list"),
  readdirSync(folder),
];
/** A repository with two commits, `first` and `second`, and a temporary folder of its own. */
const make = () => {
  const folder = mkdtempSync(join(home, "project-"));
  git(folder, "init", "-q");
  const first = commit(folder, "first");
  const second = commit(folder, "second");
  const temporary = mkdtempSync(join(home, "tmp-"));
  const start = (
    input: Readonly<Record<string, unknown>>,
    env: Readonly<Record<string, string>> = {},
  ) =>
    Bun.spawn(
      [
        process.execPath,
        MAIN,
        "run",
        "compare-command-output",
        "--input",
        JSON.stringify({ folder, base: "HEAD~1", ...input }),
      ],
      {
        cwd: home,
        env: {
          PATH: process.env["PATH"],
          HOME: home,
          TMPDIR: temporary,
          SUCO_DATA: "memory",
          ...env,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
  /** The result, or the text of the error. Nothing else changes, and nothing stays. */
  const run = async (...args: Parameters<typeof start>) => {
    const before = stateOf(folder);
    const child = start(...args);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(stateOf(folder)).toEqual(before);
    expect(readdirSync(temporary)).toEqual([]);
    return { stdout, stderr, exitCode };
  };
  return {
    folder,
    first,
    second,
    temporary,
    start,
    compare: async (...args: Parameters<typeof start>) => {
      const { stdout, stderr } = await run(...args);
      expect(stderr).toBe("");
      return decode(stdout);
    },
    fail: async (...args: Parameters<typeof start>) => {
      const { stderr, exitCode } = await run(...args);
      expect(exitCode).not.toBe(0);
      return stderr;
    },
  };
};
const sh = (script: string) => ["sh", "-c", script];

test.concurrent("the Markdown shows the command as somebody types it, and the difference", async () => {
  const { compare, first, second } = make();
  expect(
    await compare({ command: ["git", "log", "-1", "--format=%s"] }),
  ).toEqual({
    isSame: false,
    before: { commit: first, exitCode: 0 },
    after: { commit: second, exitCode: 0 },
    hasUncommittedChanges: false,
    markdown: `- Before: ${first.slice(0, 12)}, exit code 0
- After: ${second.slice(0, 12)}, exit code 0

\`\`\`diff
$ git log -1 --format=%s
@@ -1 +1 @@
-first
+second
\`\`\``,
  });
});

test.concurrent("a branch is compared with the commit where it left the main branch", async () => {
  const { compare, folder, second } = make();
  git(folder, "checkout", "-qb", "topic");
  const topic = commit(folder, "topic");
  git(folder, "checkout", "-q", "main");
  commit(folder, "somebody else");
  git(folder, "checkout", "-q", "topic");
  writeFileSync(join(folder, "a.txt"), "for later");
  git(folder, "stash", "-q");
  writeFileSync(join(folder, "a.txt"), "not committed");
  const { markdown, ...rest } = await compare({
    base: "main",
    command: ["cat", "a.txt"],
  });
  expect(rest).toMatchObject({
    before: { commit: second },
    after: { commit: topic },
    hasUncommittedChanges: true,
  });
  expect(markdown).toContain("with changes that are not committed");
  expect(markdown).toContain("-second\n");
  expect(markdown).toContain("+not committed\n");
});

test.concurrent("no difference is said clearly, and shows what both sides print", async () => {
  const { compare } = make();
  const { isSame, markdown } = await compare({
    // Through two pipes, these lines would have another order each time.
    command: sh(
      "for i in 1 2 3 4 5 6 7 8; do echo o$i; echo e$i >&2; done; printf '\\033[31m````\\033[0m\\n'; exit 3",
    ),
  });
  expect(isSame).toBe(true);
  expect(markdown).toStartWith(
    "**No difference, so no evidence of a change.**\n",
  );
  expect(markdown).toContain("exit code 3");
  expect(markdown).toContain("o1\ne1\no2\ne2\n");
  // A line of the output cannot end the block.
  expect(markdown).toContain("\n`````text\n$ sh -c 'for i in");
  expect(markdown).toEndWith("e8\n````\n`````");
});

test.concurrent("a command that fails, crashes or is not there is a result", async () => {
  const { compare, folder } = make();
  mkdirSync(join(folder, "new"));
  writeFileSync(join(folder, "new/tool"), "echo here", { mode: 0o755 });
  const missing = await compare({ command: ["new/tool", "it's"] });
  const inFolder = await compare({
    folder: join(folder, "new"),
    command: ["./tool"],
  });
  const crash = await compare({
    command: sh("echo same; grep -q second a.txt || kill -9 $$"),
  });
  expect(missing).toMatchObject({
    isSame: false,
    before: { exitCode: 127 },
    after: { exitCode: 0 },
  });
  expect(missing.markdown).toContain("$ new/tool 'it'\\''s'\n");
  // Each shell has its own words for a folder that is not there.
  expect(inFolder.markdown).toMatch(/^-.*<folder>\/new/mu);
  expect(crash).toMatchObject({
    isSame: false,
    before: { exitCode: 137 },
    after: { exitCode: 0 },
  });
});

test.concurrent("the older copy is ready for a command, and is not the repository", async () => {
  const { compare, folder, first } = make();
  git(folder, "tag", "v1", first);
  git(folder, "config", "remote.origin.url", "https://example.com/a.git");
  const marker = join(home, "hook-ran");
  mkdirSync(join(home, "hooks"));
  writeFileSync(join(home, "hooks/post-checkout"), `touch '${marker}'`, {
    mode: 0o755,
  });
  writeFileSync(
    join(home, ".gitconfig"),
    `[core]\nhooksPath = ${join(home, "hooks")}\n[clone]\ndefaultRemoteName = other\n`,
  );
  const { markdown } = await compare(
    {
      base: "v1",
      setup: sh("echo x > made; git add made; git branch from-setup"),
      command: sh(
        `git describe --tags; git remote -v; pwd; echo ${folder}/x "$HOME/y"; ls`,
      ),
    },
    // As in a hook of Git, where these are about the repository of the user.
    {
      GIT_DIR: join(folder, ".git"),
      GIT_INDEX_FILE: join(folder, ".git/index"),
      GIT_WORK_TREE: folder,
    },
  );
  expect(markdown).toContain("\n# Before, first: sh -c 'echo x > made;");
  expect(markdown).toContain("\n-v1\n+v1-1-g");
  expect(markdown).toContain(
    "\n origin\thttps://example.com/a.git (fetch)\n origin\thttps://example.com/a.git (push)\n <folder>\n <folder>/x ~/y\n a.txt\n-made",
  );
  expect(markdown).not.toContain(home);
  expect(readdirSync(home)).not.toContain("hook-ran");
});

test.concurrent("the settings of Git change nothing in the answer", async () => {
  const { compare, folder } = make();
  const settings = join(home, "settings");
  mkdirSync(join(settings, "git"), { recursive: true });
  // `git diff` would show what this program prints in place of the files.
  writeFileSync(join(settings, "git/attributes"), "* diff=other");
  writeFileSync(
    join(settings, "git/config"),
    '[diff "other"]\ntextconv = echo converted\n[status]\nshowUntrackedFiles = no\n',
  );
  writeFileSync(join(folder, "b.txt"), "not tracked");
  const { hasUncommittedChanges, markdown } = await compare(
    {
      command: sh(
        "cat a.txt; echo ' https://example.com // x'; git remote; printf 'end'; ls b.txt 2>/dev/null >&2 && printf ' '; echo",
      ),
    },
    { XDG_CONFIG_HOME: settings },
  );
  expect(hasUncommittedChanges).toBe(true);
  // Without an `origin`, the copy has none too, and a space at the end stays.
  expect(markdown).toEndWith(
    "-first https://example.com // x\n-end\n+second https://example.com // x\n+end \n```",
  );
});

test.concurrent("a difference in only the ends of the lines is there", async () => {
  const { compare, folder } = make();
  const settings = join(home, "line-ends");
  mkdirSync(join(settings, "git"), { recursive: true });
  writeFileSync(join(settings, "git/config"), "[core]\nautocrlf = input\n");
  writeFileSync(join(settings, "git/attributes"), "* text=auto");
  writeFileSync(join(folder, "b.txt"), "");
  const { isSame, markdown } = await compare(
    { command: sh("[ -e b.txt ] && printf 'one\\r\\n' || echo one") },
    { XDG_CONFIG_HOME: settings },
  );
  expect(isSame).toBe(false);
  expect(markdown).toEndWith("-one\n+one\r\n```");
});

test.concurrent("what is different each time can be left out", async () => {
  const { compare, fail } = make();
  const command = ["date", "+took %s%Nms"];
  expect(await compare({ command })).toMatchObject({ isSame: false });
  const { isSame, markdown } = await compare({ command, ignore: "[0-9]+ms" });
  expect(isSame).toBe(true);
  expect(markdown).toContain("  # … stands for [0-9]+ms\ntook …\n");
  expect(await fail({ command, ignore: "(" })).toContain(
    "Invalid regular expression",
  );
  // The rest would look like something that the command printed.
  expect(await fail({ command, ignore: "a\nb" })).toContain(
    "InvalidAbilityInput",
  );
});

test.concurrent("a long output is cut in the Markdown, but compared as a whole", async () => {
  const { compare, fail } = make();
  const { isSame, markdown } = await compare({
    command: sh("seq 9000; cat a.txt"),
  });
  expect(isSame).toBe(false);
  expect(markdown).toContain("-first");
  const same = await compare({ command: ["seq", "9000"] });
  expect(same.isSame).toBe(true);
  expect(same.markdown).toContain("\n… of 43892 characters\n```");
  expect(await fail({ command: ["yes"] })).toContain("It printed more than");
});

test.concurrent("a setup that fails is an error, and the command does not run", async () => {
  const { fail, folder } = make();
  const error = await fail({
    setup: sh("pwd; exit 9"),
    command: ["touch", join(folder, "ran")],
  });
  expect(error).toContain("Exit code 9\\n<folder>");
  expect(await fail({ base: "nope", command: ["ls"] })).toContain("nope");
});

test.concurrent("after the time limit and after Ctrl-C, nothing stays", async () => {
  const { fail, start, temporary, folder } = make();
  const file = join(temporary, "../pid");
  const stubborn = {
    setup: sh(`trap '' TERM; echo $$ > '${file}'; sleep 60`),
    command: ["ls"],
  };
  const isRunning = () =>
    Bun.spawnSync(["kill", "-0", readFileSync(file, "utf8").trim()])
      .exitCode === 0;
  expect(await fail({ ...stubborn, timeoutSeconds: 3 })).toContain("timed out");
  expect(isRunning()).toBe(false);
  rmSync(file);
  const child = start(stubborn);
  while (!existsSync(file) || readFileSync(file, "utf8") === "") {
    await Bun.sleep(50);
  }
  expect(isRunning()).toBe(true);
  child.kill("SIGINT");
  expect(await child.exited).not.toBe(0);
  expect(isRunning()).toBe(false);
  expect(readdirSync(temporary)).toEqual([]);
  expect(readdirSync(folder)).toEqual([".git", "a.txt"]);
}, 30_000);
