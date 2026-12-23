import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(
  new URL("../scripts/hooks/commit-title.sh", import.meta.url),
);

const accepts = (message: string) =>
  Bun.spawnSync([SCRIPT], { stdin: Buffer.from(message), stderr: "ignore" })
    .exitCode === 0;

test("commit titles follow Conventional Commits", () => {
  for (const title of [
    "feat: add ping-host",
    "fix(runs)!: drop the old view\n\nBREAKING CHANGE: gone",
    "chore(deps): bump effect from 4.2.2 to 4.2.3",
    "fix: x",
  ]) {
    expect(accepts(title), title).toBe(true);
  }
  for (const title of [
    "",
    "Add ping-host",
    "feature: add ping-host",
    "feat:add ping-host",
    "feat: add ping-host.",
    'Revert "feat: add ping-host"',
    "wip\n\nfeat: not the title",
    "Merge branch 'main' into feat/share",
  ]) {
    expect(accepts(title), title).toBe(false);
  }
});

test("the commit hook accepts the title that Git gives a merge", () => {
  const directory = mkdtempSync(join(tmpdir(), "suco-title-"));
  const file = join(directory, "message");
  writeFileSync(file, "Merge branch 'main' into feat/share\n");
  expect(Bun.spawnSync([SCRIPT, file]).exitCode).toBe(0);
  rmSync(directory, { recursive: true });
});
