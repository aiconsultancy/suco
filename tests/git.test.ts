import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Schema } from "effect";
import { FindMergedBranches } from "../abilities/git/find-merged-branches/contract.ts";
import { ReadGitRepositories } from "../abilities/git/read-git-repositories/contract.ts";
import { git } from "../packages/library/tests/fixtures/own-abilities.ts";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here } from "./fixtures/run.ts";

const decodeRepositories = Schema.decodeUnknownSync(
  ReadGitRepositories.contract.output,
);
const decodeMerged = Schema.decodeUnknownSync(
  FindMergedBranches.contract.output,
);
const REAL_GIT = Bun.which("git") ?? "git";

let home = "";

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-git-"));
  addFor(home, "git");
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

const call = async (
  ability: string,
  input: Readonly<Record<string, unknown>>,
  suco = here,
) => {
  const { stdout, stderr, exitCode } = await suco(
    ["run", ability, "--input", JSON.stringify(input)],
    {
      folder: home,
      env: {
        PATH: `${home}/bin:${process.env["PATH"] ?? ""}`,
        TMPDIR: home,
      },
    },
  );
  return { stdout, stderr, exitCode };
};

const run = async (
  ability: string,
  input: Readonly<Record<string, unknown>>,
) => {
  const { stdout, stderr, exitCode } = await call(ability, input);
  expect({ stderr, exitCode }).toEqual({ stderr: "", exitCode: 0 });
  const output: unknown = JSON.parse(stdout);
  return output;
};

const commitAll = (folder: string, message: string) => {
  git(folder, "add", "--all");
  git(folder, "commit", "-qm", message);
};

const initRepo = (folder: string) => {
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q");
};

const withGitWrapper = async (
  body: string,
  use: () => void | Promise<void>,
) => {
  const wrapper = join(home, "bin", "git");
  mkdirSync(dirname(wrapper), { recursive: true });
  writeFileSync(wrapper, `#!/bin/sh\n${body}\n`);
  chmodSync(wrapper, 0o755);
  try {
    await use();
  } finally {
    rmSync(join(home, "bin"), { recursive: true, force: true });
  }
};

test("read-git-repositories reads each repository below a folder, without changing the index", async () => {
  const work = mkdtempSync(join(home, "work-"));
  const remote = join(home, `remote-${Date.now()}.git`);
  mkdirSync(remote, { recursive: true });
  git(remote, "init", "--bare", "-q");

  const a = join(work, "a");
  initRepo(a);
  write(join(a, "file.txt"), "1\n");
  commitAll(a, "first");
  git(a, "remote", "add", "origin", remote);
  git(a, "push", "-q", "-u", "origin", "main");
  write(join(a, "file.txt"), "stash\n");
  git(a, "stash", "push", "-q", "-m", "saved");
  write(join(a, "file.txt"), "2\n");
  commitAll(a, "second");
  write(join(a, "file.txt"), "dirty\n");
  write(join(a, "new.txt"), "new\n");
  const index = join(a, ".git", "index");
  const before = {
    bytes: readFileSync(index),
    mtime: statSync(index).mtimeMs,
  };

  const b = join(work, "b");
  initRepo(b);
  write(join(b, "file.txt"), "1\n");
  commitAll(b, "first");
  git(b, "checkout", "-q", "--detach", "HEAD");

  const c = join(work, "group", "c");
  initRepo(c);
  write(join(c, "file.txt"), "1\n");
  commitAll(c, "first");

  const result = decodeRepositories(
    await run("read-git-repositories", { folder: work }),
  );
  expect(result).toEqual({
    repositories: [
      {
        path: "a",
        branch: "main",
        changes: 2,
        unpushed: 1,
        stashes: 1,
        lastCommitDaysAgo: 0,
      },
      {
        path: "b",
        branch: null,
        changes: 0,
        unpushed: null,
        stashes: 0,
        lastCommitDaysAgo: 0,
      },
      {
        path: "group/c",
        branch: "main",
        changes: 0,
        unpushed: null,
        stashes: 0,
        lastCommitDaysAgo: 0,
      },
    ],
    unreadable: [],
    more: false,
  });
  const after = {
    bytes: readFileSync(index),
    mtime: statSync(index).mtimeMs,
  };
  expect(after).toEqual(before);
}, 60_000);

test("read-git-repositories limits the depth and the number, and says if there are more", async () => {
  const work = mkdtempSync(join(home, "limits-"));
  for (const name of ["one", "two", "deep/a/b/repo"]) {
    const repo = join(work, name);
    initRepo(repo);
    write(join(repo, "file.txt"), "1\n");
    commitAll(repo, "first");
  }
  const limited = decodeRepositories(
    await run("read-git-repositories", { folder: work, maxRepositories: 1 }),
  );
  expect(limited.repositories.map(({ path }) => path)).toEqual(["one"]);
  expect(limited.more).toBe(true);

  const shallow = decodeRepositories(
    await run("read-git-repositories", { folder: work, maxDepth: 3 }),
  );
  expect(shallow.repositories.map(({ path }) => path)).toEqual(["one", "two"]);
  expect(shallow.more).toBe(false);

  const deep = decodeRepositories(
    await run("read-git-repositories", { folder: work, maxDepth: 4 }),
  );
  expect(deep.repositories.map(({ path }) => path)).toEqual([
    "deep/a/b/repo",
    "one",
    "two",
  ]);

  const itself = decodeRepositories(
    await run("read-git-repositories", { folder: join(work, "one") }),
  );
  expect(itself.repositories[0]).toMatchObject({ path: "." });
}, 60_000);

test("read-git-repositories reads a bare repository, a linked worktree and a submodule", async () => {
  const work = mkdtempSync(join(home, "kinds-"));
  const bare = join(work, "bare.git");
  mkdirSync(bare, { recursive: true });
  git(bare, "init", "--bare", "-q");

  const mainrepo = join(work, "mainrepo");
  initRepo(mainrepo);
  write(join(mainrepo, "file.txt"), "1\n");
  commitAll(mainrepo, "first");
  const head = git(mainrepo, "rev-parse", "HEAD");
  git(bare, "config", "core.logAllRefUpdates", "always");
  git(mainrepo, "push", "-q", bare, "main:main");
  git(home, "--git-dir", bare, "update-ref", "-m", "stash", "refs/stash", head);
  git(mainrepo, "worktree", "add", "-q", join(work, "linked"), "-b", "linked");
  const nested = join(bare, "extra", "nested");
  initRepo(nested);
  write(join(nested, "file.txt"), "1\n");
  commitAll(nested, "inside bare");

  const subsrc = join(home, "subsrc");
  initRepo(subsrc);
  write(join(subsrc, "sub.txt"), "sub\n");
  commitAll(subsrc, "sub");
  const superrepo = join(work, "super");
  initRepo(superrepo);
  write(join(superrepo, "file.txt"), "super\n");
  commitAll(superrepo, "super");
  git(
    superrepo,
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    "-q",
    subsrc,
    "sub",
  );

  const result = decodeRepositories(
    await run("read-git-repositories", { folder: work }),
  );
  expect(result.repositories.map(({ path }) => path)).toEqual([
    "bare.git",
    "linked",
    "mainrepo",
    "super",
    "super/sub",
  ]);
  expect(result.repositories.find(({ path }) => path === "bare.git")).toEqual({
    path: "bare.git",
    branch: "main",
    changes: 0,
    unpushed: null,
    stashes: 1,
    lastCommitDaysAgo: 0,
  });
}, 60_000);

test("read-git-repositories reports unreadable folders and failed commands without stopping", async () => {
  const work = mkdtempSync(join(home, "problems-"));
  const good = join(work, "good");
  initRepo(good);
  write(join(good, "file.txt"), "1\n");
  commitAll(good, "first");
  const locked = join(work, "locked");
  mkdirSync(locked);
  chmodSync(locked, 0o000);
  const broken = join(work, "broken");
  mkdirSync(broken);
  write(join(broken, ".git"), "gitdir: /gone\n");
  try {
    const result = decodeRepositories(
      await run("read-git-repositories", { folder: work }),
    );
    expect(result.repositories).toEqual([
      {
        path: "good",
        branch: "main",
        changes: 0,
        unpushed: null,
        stashes: 0,
        lastCommitDaysAgo: 0,
      },
    ]);
    expect(result.unreadable).toEqual([
      { path: "broken", reason: expect.stringContaining("broken/.git") },
      { path: "locked", reason: expect.any(String) },
    ]);
  } finally {
    chmodSync(locked, 0o755);
  }
}, 60_000);

test("read-git-repositories gives null for no commits, and an empty count is a problem", async () => {
  const work = mkdtempSync(join(home, "empty-"));
  const empty = join(work, "empty");
  initRepo(empty);
  const result = decodeRepositories(
    await run("read-git-repositories", { folder: work }),
  );
  expect(result.repositories[0]).toMatchObject({
    path: "empty",
    branch: "main",
    changes: 0,
    unpushed: null,
    stashes: 0,
    lastCommitDaysAgo: null,
  });

  const repo = join(work, "withcommit");
  initRepo(repo);
  write(join(repo, "file.txt"), "1\n");
  commitAll(repo, "first");
  await withGitWrapper(
    `for arg in "$@"; do
  if [ "$arg" = "log" ]; then
    exit 0
  fi
done
exec '${REAL_GIT}' "$@"`,
    async () => {
      const blank = decodeRepositories(
        await run("read-git-repositories", { folder: work }),
      );
      expect(blank.unreadable).toEqual([
        {
          path: "withcommit",
          reason: expect.stringContaining("lastCommitDaysAgo"),
        },
      ]);
    },
  );
}, 60_000);

test("read-git-repositories and find-merged-branches pass the safe Git options on each call", async () => {
  const work = mkdtempSync(join(home, "safe-"));
  const repo = join(work, "repo");
  initRepo(repo);
  write(join(repo, "file.txt"), "1\n");
  commitAll(repo, "first");
  git(repo, "checkout", "-q", "-b", "open");
  write(join(repo, "open.txt"), "open\n");
  commitAll(repo, "open");
  git(repo, "checkout", "-q", "main");
  const log = join(home, "args.log");
  write(log, "");
  await withGitWrapper(
    `printf '%s\\n' "$*" >> '${log}'\nexec '${REAL_GIT}' "$@"`,
    async () => {
      await run("read-git-repositories", { folder: repo });
      await run("find-merged-branches", { folder: repo });
    },
  );
  const calls = readFileSync(log, "utf8").trim().split("\n");
  expect(calls.length).toBeGreaterThan(5);
  for (const line of calls) {
    expect(line).toStartWith(
      "--no-pager --no-replace-objects -c core.fsmonitor=false -c core.pager=cat -c log.showSignature=false ",
    );
  }
  expect(
    calls.some((line) =>
      line.includes(" diff --quiet --no-ext-diff --no-textconv "),
    ),
  ).toBe(true);
}, 60_000);

test("find-merged-branches finds ancestry and real squash merges and no false matches", async () => {
  const repo = mkdtempSync(join(home, "branches-"));
  git(repo, "init", "-q");
  write(join(repo, "base.txt"), "base\n");
  commitAll(repo, "base");

  git(repo, "checkout", "-q", "-b", "real-merge");
  write(join(repo, "merged.txt"), "merged\n");
  commitAll(repo, "merged work");
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "--no-ff", "-m", "merge real-merge", "real-merge");

  git(repo, "checkout", "-q", "-b", "real-squash");
  write(join(repo, "squashed.txt"), "squashed\n");
  commitAll(repo, "one change");
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "--squash", "real-squash");
  git(repo, "commit", "-qm", "squash real-squash");

  git(repo, "checkout", "-q", "-b", "space-only");
  write(join(repo, "base.txt"), "base \n");
  commitAll(repo, "only a space");
  git(repo, "checkout", "-q", "main");

  git(repo, "checkout", "-q", "-b", "reverted");
  write(join(repo, "reverted.txt"), "reverted\n");
  commitAll(repo, "reverted work");
  const picked = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "main");
  write(join(repo, "advance.txt"), "advance\n");
  commitAll(repo, "advance main");
  git(repo, "cherry-pick", "--no-edit", picked);
  git(repo, "revert", "--no-edit", "HEAD");

  git(repo, "checkout", "-q", "-b", "empty");
  git(repo, "commit", "--allow-empty", "-qm", "nothing");
  git(repo, "checkout", "-q", "main");

  git(repo, "checkout", "-q", "-b", "side");
  write(join(repo, "side.txt"), "side\n");
  commitAll(repo, "side");
  const sideSha = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "main");
  git(repo, "checkout", "-q", "-b", "evil-merge");
  write(join(repo, "own.txt"), "own\n");
  commitAll(repo, "own");
  const ownSha = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "side", "--", "side.txt");
  write(join(repo, "extra.txt"), "extra\n");
  git(repo, "add", "--all");
  const tree = git(repo, "write-tree");
  const mergeSha = git(
    repo,
    "commit-tree",
    tree,
    "-p",
    ownSha,
    "-p",
    sideSha,
    "-m",
    "merge with extra",
  );
  git(repo, "reset", "--hard", mergeSha);
  git(repo, "checkout", "-q", "main");

  git(repo, "checkout", "-q", "--orphan", "orphan");
  git(repo, "rm", "-rq", "--cached", ".");
  git(repo, "add", "--all");
  git(repo, "commit", "-qm", "orphan with same tree");
  git(repo, "checkout", "-q", "main");

  git(repo, "checkout", "-q", "-b", "went-on");
  write(join(repo, "went.txt"), "went\n");
  commitAll(repo, "went");
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "--squash", "went-on");
  git(repo, "commit", "-qm", "squash went-on");
  git(repo, "checkout", "-q", "went-on");
  write(join(repo, "after.txt"), "after\n");
  commitAll(repo, "after squash");
  git(repo, "checkout", "-q", "main");

  git(repo, "checkout", "-q", "-b", "checked-out");
  write(join(repo, "checked.txt"), "checked\n");
  commitAll(repo, "checked");
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "checked-out");

  git(repo, "checkout", "-q", "-b", "linked");
  write(join(repo, "linked.txt"), "linked\n");
  commitAll(repo, "linked");
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "linked");
  git(repo, "worktree", "add", "-q", join(home, "linked-tree"), "linked");
  git(repo, "checkout", "-q", "checked-out");
  git(repo, "tag", "real-squash", "main");

  const mergeCommit = git(repo, "rev-parse", "refs/heads/real-merge");
  const squashCommit = git(repo, "rev-parse", "refs/heads/real-squash");
  const result = decodeMerged(
    await run("find-merged-branches", { folder: repo }),
  );
  expect(result).toEqual({
    repository: repo,
    main: "main",
    branches: [
      {
        name: "real-merge",
        commit: mergeCommit,
        how: "merged",
        delete: `git -C '${repo}' branch -d -- 'real-merge'`,
      },
      {
        name: "real-squash",
        commit: squashCommit,
        how: "squash",
        delete: `git -C '${repo}' branch -D -- 'real-squash'`,
      },
    ],
  });
  expect(
    git(repo, "branch", "--format=%(refname:short)").split("\n"),
  ).toContain("checked-out");
  expect(
    git(repo, "branch", "--format=%(refname:short)").split("\n"),
  ).toContain("linked");
}, 120_000);

test("find-merged-branches uses only ancestry on Git older than 2.38 and says so", async () => {
  const repo = mkdtempSync(join(home, "oldgit-"));
  git(repo, "init", "-q");
  write(join(repo, "base.txt"), "base\n");
  commitAll(repo, "base");
  git(repo, "checkout", "-q", "-b", "merged");
  write(join(repo, "merged.txt"), "merged\n");
  commitAll(repo, "merged");
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "--no-ff", "-m", "merge merged", "merged");
  git(repo, "checkout", "-q", "-b", "squashed");
  write(join(repo, "squashed.txt"), "squashed\n");
  commitAll(repo, "squashed");
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "--squash", "squashed");
  git(repo, "commit", "-qm", "squash squashed");
  await withGitWrapper(
    `for arg in "$@"; do
  if [ "$arg" = "--write-tree" ]; then
    echo "fatal: unknown rev --write-tree" >&2
    exit 128
  fi
done
exec '${REAL_GIT}' "$@"`,
    async () => {
      const result = decodeMerged(
        await run("find-merged-branches", { folder: repo }),
      );
      expect(result.main).toBe("main");
      expect(result.branches.map(({ name }) => name)).toEqual(["merged"]);
      expect(result.note).toContain("2.38");
    },
  );
}, 60_000);

test("find-merged-branches reports a custom main and a missing main, and works on master", async () => {
  const master = mkdtempSync(join(home, "master-"));
  git(master, "init", "-q", "--initial-branch=master");
  write(join(master, "base.txt"), "base\n");
  commitAll(master, "base");
  git(master, "checkout", "-q", "-b", "old");
  write(join(master, "old.txt"), "old\n");
  commitAll(master, "old");
  git(master, "checkout", "-q", "master");
  git(master, "merge", "-q", "old");
  expect(
    decodeMerged(await run("find-merged-branches", { folder: master })),
  ).toMatchObject({
    main: "master",
    branches: [{ name: "old", how: "merged" }],
  });

  const custom = mkdtempSync(join(home, "custom-"));
  git(custom, "init", "-q", "-b", "trunk");
  write(join(custom, "base.txt"), "base\n");
  commitAll(custom, "base");
  git(custom, "checkout", "-q", "-b", "old");
  write(join(custom, "old.txt"), "old\n");
  commitAll(custom, "old");
  git(custom, "checkout", "-q", "trunk");
  git(custom, "merge", "-q", "old");
  expect(
    decodeMerged(
      await run("find-merged-branches", { folder: custom, main: "trunk" }),
    ),
  ).toMatchObject({
    main: "trunk",
    branches: [{ name: "old", how: "merged" }],
  });
  const missing = await call(
    "find-merged-branches",
    {
      folder: custom,
      main: "gone",
    },
    asProgram,
  );
  expect(missing.exitCode).not.toBe(0);
  expect(missing.stderr).toContain("MainBranchNotFound");
  expect(missing.stderr).toContain("gone");

  const empty = mkdtempSync(join(home, "empty-"));
  const notRepo = await call(
    "find-merged-branches",
    { folder: empty },
    asProgram,
  );
  expect(notRepo.exitCode).not.toBe(0);
  expect(notRepo.stderr).toContain("not a git repository");
}, 60_000);

test("find-merged-branches does not run a merge driver from the repository", async () => {
  const repo = mkdtempSync(join(home, "driver-"));
  const marker = join(repo, "driver-ran");
  git(repo, "init", "-q");
  write(join(repo, ".gitattributes"), "conflict.txt merge=ours\n");
  write(join(repo, "conflict.txt"), "base\n");
  commitAll(repo, "base");
  git(repo, "checkout", "-q", "-b", "conflicted");
  write(join(repo, "conflict.txt"), "branch\n");
  commitAll(repo, "branch");
  git(repo, "checkout", "-q", "main");
  write(join(repo, "conflict.txt"), "main\n");
  commitAll(repo, "main");
  git(repo, "config", "merge.ours.driver", `sh -c "touch '${marker}'"`);
  const result = decodeMerged(
    await run("find-merged-branches", { folder: repo }),
  );
  expect(result.branches).toEqual([]);
  expect(existsSync(marker)).toBe(false);
}, 60_000);

test("read-git-repositories handles a gone upstream and untracked files turned off", async () => {
  const work = mkdtempSync(join(home, "upstream-"));
  const repo = join(work, "repo");
  initRepo(repo);
  write(join(repo, "file.txt"), "1\n");
  commitAll(repo, "first");
  const remote = join(home, `gone-${Date.now()}.git`);
  mkdirSync(remote, { recursive: true });
  git(remote, "init", "--bare", "-q");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");
  git(remote, "update-ref", "-d", "refs/heads/main");
  git(repo, "update-ref", "-d", "refs/remotes/origin/main");
  git(repo, "config", "status.showUntrackedFiles", "no");
  write(join(repo, "untracked.txt"), "new\n");
  const result = decodeRepositories(
    await run("read-git-repositories", { folder: work }),
  );
  expect(result.repositories[0]).toEqual({
    path: "repo",
    branch: "main",
    changes: 1,
    unpushed: null,
    stashes: 0,
    lastCommitDaysAgo: 0,
  });
}, 60_000);

test("read-git-repositories refuses input limits outside their range", async () => {
  const work = mkdtempSync(join(home, "ranges-"));
  for (const input of [
    { folder: work, maxDepth: 11 },
    { folder: work, maxDepth: -1 },
    { folder: work, maxRepositories: 0 },
    { folder: work, maxRepositories: 501 },
    { folder: work, timeoutSeconds: 0 },
    { folder: work, timeoutSeconds: 301 },
  ]) {
    expect((await call("read-git-repositories", input)).exitCode).not.toBe(0);
  }
  expect(
    (
      await call("find-merged-branches", {
        folder: work,
        timeoutSeconds: 301,
      })
    ).exitCode,
  ).not.toBe(0);
}, 60_000);

test("read-git-repositories does not call a folder with HEAD and objects a bare repository", async () => {
  const work = mkdtempSync(join(home, "fake-bare-"));
  const fake = join(work, "normal");
  mkdirSync(join(fake, "objects"), { recursive: true });
  write(join(fake, "HEAD"), "ref: refs/heads/main\n");
  const result = decodeRepositories(
    await run("read-git-repositories", { folder: work }),
  );
  expect(result.repositories).toEqual([]);
}, 60_000);

test("find-merged-branches ignores replace objects and grafts", async () => {
  const work = mkdtempSync(join(home, "history-"));
  const replaced = join(work, "replaced");
  initRepo(replaced);
  write(join(replaced, "base.txt"), "base\n");
  commitAll(replaced, "base");
  git(replaced, "checkout", "-q", "-b", "other");
  write(join(replaced, "other.txt"), "other\n");
  commitAll(replaced, "other");
  const otherSha = git(replaced, "rev-parse", "refs/heads/other");
  git(replaced, "checkout", "-q", "main");
  write(join(replaced, "main.txt"), "main\n");
  commitAll(replaced, "main");
  const mainSha = git(replaced, "rev-parse", "refs/heads/main");
  git(replaced, "replace", otherSha, mainSha);
  expect(
    decodeMerged(await run("find-merged-branches", { folder: replaced }))
      .branches,
  ).toEqual([]);

  const grafted = join(work, "grafted");
  initRepo(grafted);
  write(join(grafted, "base.txt"), "base\n");
  commitAll(grafted, "base");
  git(grafted, "checkout", "-q", "-b", "old");
  write(join(grafted, "old.txt"), "old\n");
  commitAll(grafted, "old");
  const oldSha = git(grafted, "rev-parse", "refs/heads/old");
  git(grafted, "checkout", "-q", "main");
  write(join(grafted, "main.txt"), "main\n");
  commitAll(grafted, "main");
  const head = git(grafted, "rev-parse", "refs/heads/main");
  write(join(grafted, ".git", "info", "grafts"), `${head} ${oldSha}\n`);
  expect(
    decodeMerged(await run("find-merged-branches", { folder: grafted }))
      .branches,
  ).toEqual([]);
}, 60_000);

test("find-merged-branches replaces the union merge driver for merge-tree", async () => {
  const repo = mkdtempSync(join(home, "union-"));
  const log = join(repo, "env.log");
  initRepo(repo);
  write(join(repo, "base.txt"), "base\n");
  commitAll(repo, "base");
  git(repo, "checkout", "-q", "-b", "other");
  write(join(repo, "base.txt"), "branch\n");
  commitAll(repo, "branch");
  git(repo, "checkout", "-q", "main");
  write(join(repo, "base.txt"), "main\n");
  git(repo, "config", "merge.default", "union");
  commitAll(repo, "main");
  await withGitWrapper(
    `for arg in "$@"; do
  if [ "$arg" = "merge-tree" ]; then
    {
      echo "count=$GIT_CONFIG_COUNT"
      env | grep '^GIT_CONFIG_' | sort
    } >> '${log}'
  fi
done
exec '${REAL_GIT}' "$@"`,
    async () => {
      const result = decodeMerged(
        await run("find-merged-branches", { folder: repo }),
      );
      expect(result.branches).toEqual([]);
      const recorded = readFileSync(log, "utf8");
      expect(recorded).toContain("=merge.default");
      expect(recorded).toContain("=merge.union.driver");
      expect(recorded).toContain("=false");
      expect(recorded).toContain("=text");
    },
  );
}, 60_000);
