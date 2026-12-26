import { expect, test } from "bun:test";
import { chmodSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const EXAMPLES = join(ROOT, "examples");

test("each command in the README of the examples gives the result there", async () => {
  const home = mkdtempSync(join(tmpdir(), "suco-examples-"));
  const project = join(home, "project");
  const sh = (command: string) => {
    const { stdout, stderr, exitCode } = Bun.spawnSync(["sh", "-c", command], {
      cwd: project,
      env: {
        PATH: `${home}:${process.env["PATH"] ?? ""}`,
        HOME: home,
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_STATE_HOME: join(home, "state"),
        SUCO_DATA: join(home, "data"),
      },
    });
    if (exitCode !== 0) {
      throw new Error(`${command}\n${String(stderr)}`);
    }
    return String(stdout);
  };
  try {
    cpSync(EXAMPLES, project, { recursive: true });
    const suco = join(home, "suco");
    writeFileSync(
      suco,
      `#!/bin/sh\nexec "${ROOT}/packages/cli/src/main.ts" "$@"\n`,
    );
    chmodSync(suco, 0o755);
    writeFileSync(
      join(project, ".env"),
      "SHOP_URL=a\nexport DATABASE_URL=b\n# MAIL_KEY=c\n",
    );
    sh(`git init -q -b main && git config user.name a && git config user.email a@a.invalid
      git add . && git commit -qm "The shop" && git tag v1.0.0
      git commit -q --allow-empty -m "feat: send mail"
      git commit -q --allow-empty -m "fix: send mail once"
      suco trust check-deploy && suco trust free-disk-space && suco trust check-servers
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

    const text = await Bun.file(join(EXAMPLES, "README.md")).text();
    const examples = [
      ...text.matchAll(/```sh\n(.*?)```\n\n```json\n(.*?)```/gsu),
    ];
    expect(examples).toHaveLength(text.split("```sh\n").length - 1);
    const enough = `suco run free-disk-space --input '{"belowPercent":1,"days":30}'`;
    expect(JSON.parse(sh(enough))).toMatchObject({ removed: [] });
    for (const [, command = "", result = ""] of examples) {
      // The disk here is not full, and it has other folders.
      const run = command.replace(/(?<=>= |"belowPercent":)10\b/u, "100");
      expect({ command, result: JSON.parse(sh(run)) }).toEqual({
        command,
        result: JSON.parse(result, (key, value: unknown): unknown => {
          if (key === "freePercent") {
            return expect.any(Number);
          }
          return key === "folder"
            ? expect.stringMatching(/[\\/]old-idea$/u)
            : value;
        }),
      });
    }
    expect(sh("ls ..")).not.toContain("old-idea");
    expect(sh("git branch --list old-idea")).toContain("old-idea");

    // It never gives the repository itself, `main`, or the worktree that it runs in.
    sh(`git switch -qc old-branch && git worktree add -q ../main main
      git -C ../no-branch switch -qc here
      cd .git && touch -t 202001010000 index worktrees/main/index worktrees/no-branch/index`);
    const find = `suco run find-old-worktrees --input '{"days":30}'`;
    expect(JSON.parse(sh(`cd ../no-branch && ${find}`))).toEqual({
      worktrees: [],
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
