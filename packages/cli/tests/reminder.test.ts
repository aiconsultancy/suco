import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const START = "<!-- suco:start -->";
const END = "<!-- suco:end -->";

let home = "";
let project = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "suco-remind-"));
  project = join(home, "project");
  mkdirSync(join(project, ".git"), { recursive: true });
  mkdirSync(join(project, "src"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const agents = () => join(project, "AGENTS.md");
const read = () => readFileSync(agents(), "utf8");

const suco = (...args: ReadonlyArray<string>) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync([MAIN, ...args], {
    // A command in a folder of the project changes the file at its top.
    cwd: join(project, "src"),
    env: { PATH: process.env["PATH"], HOME: home, SUCO_DATA: "memory" },
  });
  return { exitCode, stdout: String(stdout), stderr: String(stderr) };
};

test("remind shows the change first, writes it once, and takes it out again", () => {
  for (const text of [
    "# Rules\n\nBe kind.\n",
    "# Rules\r\n\r\nBe kind.\r\n",
    "\uFEFF# Rules\n\nNo line break at the end",
    "",
  ]) {
    writeFileSync(agents(), text);
    const shown = suco("remind");
    expect(shown).toMatchObject({ exitCode: 0, stderr: "" });
    expect(shown.stdout).toContain('"written": false');
    expect(shown.stdout).toContain(START);
    expect(read()).toBe(text);

    expect(suco("remind", "--write").stdout).toContain('"written": true');
    const written = read();
    expect(written.startsWith(text)).toBe(true);
    expect(written.split(START)).toHaveLength(2);
    // It has only the line breaks of the file.
    expect(/\r\n/u.test(written)).toBe(text.includes("\r\n"));
    expect(/[^\r]\n/u.test(written)).toBe(!text.includes("\r\n"));

    const old = new Date(0);
    utimesSync(agents(), old, old);
    expect(suco("remind", "--write").stdout).toContain('"written": false');
    expect(statSync(agents()).mtime).toEqual(old);

    expect(suco("remind", "--remove").stdout).toContain('"written": false');
    expect(read()).toBe(written);
    expect(suco("remind", "--remove", "--write").exitCode).toBe(0);
    expect(existsSync(agents()) ? read() : "").toBe(text);
    expect(suco("remind", "--remove", "--write").stdout).toContain(
      '"written": false',
    );
  }
}, 60_000);

test("remind changes only what is between the markers", () => {
  const before = "# Rules\n\nOne.\n\n";
  const after = "\n\nTwo, and a marker-like <!-- note -->.\n";
  writeFileSync(agents(), `${before}${START}\nAn old text.\n${END}${after}`);
  const { stdout } = suco("remind", "--write");
  expect(stdout).toContain("An old text.");
  expect(stdout).toContain('"line": 5');
  expect(read().startsWith(`${before}${START}\n`)).toBe(true);
  expect(read().endsWith(`${END}${after}`)).toBe(true);
  expect(read()).not.toContain("An old text.");
  suco("remind", "--remove", "--write");
  expect(read()).toBe(`# Rules\n\nOne.\n${after.slice(1)}`);
}, 30_000);

test("remind refuses a file with markers that are not a pair", () => {
  for (const text of [
    `${START}\nNo end.\n`,
    `No start.\n${END}\n`,
    `${END}\nWrong order.\n${START}\n`,
    `${START}\na\n${END}\n${START}\nb\n${END}\n`,
    `${START}\n${START}\nTwo starts.\n${END}\n`,
  ]) {
    writeFileSync(agents(), text);
    for (const more of [[], ["--remove"]]) {
      const { exitCode, stderr } = suco("remind", "--write", ...more);
      expect(exitCode).toBe(1);
      expect(stderr).toContain("ReminderNotWritten");
      expect(read()).toBe(text);
    }
  }
  const bytes = Buffer.from([0x23, 0xff, 0xfe, 0x0a]);
  writeFileSync(agents(), bytes);
  expect(suco("remind", "--write").stderr).toContain("UTF-8");
  expect(readFileSync(agents())).toEqual(bytes);
}, 60_000);

test("remind makes AGENTS.md, and says if Claude Code does not read it", () => {
  const claude = join(project, "CLAUDE.md");
  expect(suco("remind", "--write").stdout).not.toContain('"note"');
  expect(read().startsWith(START)).toBe(true);

  // This one is enough for Claude Code to leave out AGENTS.md.
  writeFileSync(claude, "# Only for Claude\n");
  expect(suco("remind").stdout).toContain("Add the line @AGENTS.md there");
  writeFileSync(claude, "# For Claude\n\n@AGENTS.md\n");
  expect(suco("remind").stdout).not.toContain('"note"');

  // One of the two is enough, and the path is relative to the file.
  const other = join(project, ".claude/CLAUDE.md");
  mkdirSync(join(project, ".claude"));
  writeFileSync(other, "# Only for Claude\n");
  expect(suco("remind").stdout).not.toContain('"note"');
  rmSync(claude);
  expect(suco("remind").stdout).toContain("Add the line @../AGENTS.md there");
  writeFileSync(other, "@AGENTS.md\n");
  expect(suco("remind").stdout).toContain('"note"');
  writeFileSync(other, "See @../AGENTS.md.\n");
  expect(suco("remind").stdout).not.toContain('"note"');
  rmSync(other);

  symlinkSync("AGENTS.md", claude);
  expect(suco("remind").stdout).not.toContain('"note"');

  expect(suco("remind", "--remove", "--write").exitCode).toBe(0);
  expect(existsSync(agents())).toBe(false);
}, 60_000);

test("remind follows a link in the project, and refuses one that leaves it", () => {
  const claude = join(project, "CLAUDE.md");
  writeFileSync(claude, "# Rules\n");
  symlinkSync("CLAUDE.md", agents());
  expect(suco("remind", "--write").stdout).not.toContain('"note"');
  expect(lstatSync(agents()).isSymbolicLink()).toBe(true);
  expect(readFileSync(claude, "utf8")).toContain(START);

  const outside = join(home, "mine.md");
  writeFileSync(outside, "# Mine\n");
  rmSync(agents());
  symlinkSync(outside, agents());
  expect(suco("remind", "--write").stderr).toContain("outside of this project");
  expect(readFileSync(outside, "utf8")).toBe("# Mine\n");

  rmSync(outside);
  expect(suco("remind", "--write").stderr).toContain("not there");
  expect(existsSync(outside)).toBe(false);
}, 60_000);
