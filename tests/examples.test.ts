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
    sh(`git init -q && git config user.name a && git config user.email a@a.invalid
      git add . && git commit -qm "The shop" && git tag v1.0.0
      git commit -q --allow-empty -m "feat: send mail"
      git commit -q --allow-empty -m "fix: send mail once"
      suco trust check-deploy`);

    const text = await Bun.file(join(EXAMPLES, "README.md")).text();
    const examples = [
      ...text.matchAll(/```sh\n(.*?)```\n\n```json\n(.*?)```/gsu),
    ];
    expect(examples).toHaveLength(text.split("```sh\n").length - 1);
    for (const [, command = "", result = ""] of examples) {
      expect({ command, result: JSON.parse(sh(command)) }).toEqual({
        command,
        result: JSON.parse(result),
      });
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
