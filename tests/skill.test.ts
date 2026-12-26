import { expect, test } from "bun:test";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const skill = readFileSync(join(ROOT, "skills/suco/SKILL.md"), "utf8");
const [contract = "", implementation = "", commands = ""] = [
  ...skill.matchAll(/^```(?:ts|sh)\n(.*?)^```$/gmsu),
].map(([, code]) => code);
const [, workflow = ""] = /^```yaml\n(.*?)^```$/msu.exec(skill) ?? [];

test("the examples of the skill work, and the first is that of create-ability without a type error", async () => {
  const home = mkdtempSync(join(tmpdir(), "suco-"));
  const project = join(home, "project");
  const run = (...command: Array<string>) => {
    const { stdout, stderr, exitCode } = Bun.spawnSync(command, {
      cwd: project,
      // `CI` lets trust pass without a question.
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        SUCO_DATA: "memory",
        CI: "1",
      },
    });
    expect({ command, exitCode, stderr: String(stderr) }).toEqual({
      command,
      exitCode: 0,
      stderr: "",
    });
    return String(stdout);
  };
  const files = { "contract.ts": contract, "run.ts": implementation };
  try {
    for (const [name, version] of [
      ["a", "1.0.0"],
      ["b", "2.0.0"],
    ]) {
      const path = join(project, "packages", `${name}`, "package.json");
      await Bun.write(path, JSON.stringify({ name, version }));
    }
    run("git", "init", "-q");
    run(
      "git",
      "-c",
      "user.name=a",
      "-c",
      "user.email=a@a.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "a",
    );
    run("git", "tag", "a@1.0.0");
    // A link to the script or to the skill works, also in a folder with a space.
    const suco = join(home, "a suco");
    symlinkSync(join(ROOT, "skills/suco/scripts/suco"), suco);
    const linked = join(home, "a skill");
    symlinkSync(join(ROOT, "skills/suco"), linked);
    const input = {
      repository: project,
      name: "find-untagged",
      description: "Which packages have a version without a Git tag?",
    };
    run(suco, "run", "create-ability", "--input", JSON.stringify(input));
    const folder = join(project, ".agents/abilities/find-untagged");
    for (const [file, code] of Object.entries(files)) {
      expect(readFileSync(join(folder, file), "utf8")).toBe(code);
    }

    const printed = run(
      "sh",
      "-c",
      commands.replace("<folder of this skill>", linked),
    );
    expect(printed).toContain('"abilities": [\n    "find-untagged"\n  ]');
    expect(JSON.parse(printed.slice(printed.lastIndexOf("\n{")))).toEqual({
      untagged: [{ name: "b", version: "2.0.0" }],
    });

    const flow = join(project, ".agents/abilities/note-down-hosts");
    await Bun.write(join(flow, "workflow.yaml"), workflow);
    run(suco, "trust", "note-down-hosts");
    const hosts = ["127.0.0.1", "down.invalid"];
    const given = JSON.stringify({ hosts });
    // The second time, the file is there.
    for (const _ of [1, 2]) {
      expect(
        JSON.parse(run(suco, "run", "note-down-hosts", "--input", given)),
      ).toEqual({
        down: [{ host: "down.invalid", path: "down/down.invalid" }],
      });
    }
    expect(readFileSync(join(project, "down/down.invalid"), "utf8")).toBe(
      "down.invalid does not answer",
    );

    // As in Suco itself, whose package has the name `suco`.
    const types = join(home, "types");
    cpSync(folder, types, { recursive: true });
    for (const name of ["package.json", "node_modules", "packages"]) {
      symlinkSync(join(ROOT, name), join(types, name));
    }
    const config = { extends: join(ROOT, "tsconfig.json"), files: ["run.ts"] };
    await Bun.write(join(types, "tsconfig.json"), JSON.stringify(config));
    const tsc = join(ROOT, "node_modules/typescript/bin/tsc");
    expect(run("bun", tsc, "--noEmit", "-p", types)).toBe("");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
