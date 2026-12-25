import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  contract,
  HELLO,
  live,
} from "../../library/tests/fixtures/own-abilities.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const FOLDER = ".agents/abilities";

let home = "";
let project = "";

const git = (folder: string, ...args: ReadonlyArray<string>) => {
  const { exitCode, stderr } = Bun.spawnSync(["git", ...args], {
    cwd: folder,
    env: { PATH: process.env["PATH"], HOME: home },
  });
  expect(`${String(exitCode)} ${String(stderr)}`).toStartWith("0 ");
};
const commitAs = (email: string, folder = project) => {
  git(folder, "add", "--all");
  const settings = ["-c", "user.name=test", "-c", `user.email=${email}`];
  git(folder, ...settings, "commit", "--quiet", "--message=test");
};
const ability = async (name: string, imports = "", root = project) => {
  const folder = join(root, FOLDER, name);
  await Bun.write(`${folder}/contract.ts`, contract("Made", name));
  await Bun.write(`${folder}/live.ts`, live("Made", HELLO, imports));
};

beforeAll(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "suco-trust-")));
  project = join(home, "project");
  git(home, "init", "--quiet", "--initial-branch=main", project);
  git(project, "config", "user.email", "me@a.invalid");
  await ability("of-kim");
  await ability("changed");
  await Bun.write(`${project}/${FOLDER}/_words/en.ts`, "export const a = 1;\n");
  commitAs("kim@a.invalid");
  git(project, "switch", "--quiet", "--create", "branch-of-kim");
  await ability("from-branch");
  commitAs("kim@a.invalid");
  git(project, "switch", "--quiet", "main");
  await ability("mine");
  commitAs("me@a.invalid");
  await ability("new");
  await ability("uses-kims", 'import "../of-kim/contract.ts";');
  await ability("uses-helper", 'import "../_words/en.ts";');
  await ability("changed", "// Only this line is new.");
  git(project, "checkout", "branch-of-kim", "--", `${FOLDER}/from-branch`);
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const envOf = (state: string, more: Readonly<Record<string, string>>) => ({
  PATH: process.env["PATH"],
  HOME: home,
  XDG_STATE_HOME: state,
  SUCO_DATA: "memory",
  // Git sets this when it runs a hook.
  GIT_DIR: join(home, "other/.git"),
  ...more,
});
const newState = () => mkdtempSync(join(home, "state-"));

const trustIn = (
  folder: string,
  name: string,
  more: Readonly<Record<string, string>> = {},
) => {
  const state = newState();
  const { exitCode, stderr } = Bun.spawnSync([MAIN, "trust", name], {
    cwd: folder,
    env: envOf(state, more),
  });
  const error = String(stderr);
  // It fails before it copies.
  expect(existsSync(join(state, "suco/trusted"))).toBe(exitCode === 0);
  if (exitCode === 0) {
    return "trusted";
  }
  const refusal: unknown = JSON.parse(error.slice(error.indexOf("{")));
  return refusal;
};
const refused = (...folders: ReadonlyArray<string>) => ({
  _tag: "TrustNotConfirmed",
  folders,
  next: expect.stringContaining("only the user can trust it"),
});

test.each([
  ["mine", "trusted"],
  ["new", "trusted"],
  ["of-kim", refused("of-kim")],
  ["changed", refused("changed")],
  ["uses-kims", refused("of-kim")],
  ["uses-helper", refused("_words")],
  ["from-branch", refused("from-branch")],
])("without a person, trust of `%s`", (name, expected) => {
  expect(trustIn(project, name)).toEqual(expected);
});

test("trust does not guess who committed the code", async () => {
  const shallow = join(home, "shallow");
  git(home, "clone", "--quiet", "--depth=1", `file://${project}`, shallow);
  git(shallow, "config", "user.email", "me@a.invalid");
  expect(trustIn(shallow, "of-kim")).toEqual(refused("of-kim"));

  const nobody = join(home, "nobody");
  git(home, "clone", "--quiet", project, nobody);
  renameSync(join(nobody, FOLDER, "_words"), join(nobody, FOLDER, "_no-email"));
  await ability("mine", 'import "../_no-email/en.ts";', nobody);
  commitAs("", nobody);
  expect(trustIn(nobody, "mine")).toEqual(refused("_no-email", "mine"));

  const broken = join(home, "broken");
  cpSync(join(project, FOLDER), join(broken, FOLDER), { recursive: true });
  mkdirSync(join(broken, ".git"));
  expect(trustIn(broken, "mine")).toEqual(refused("mine"));
});

test("trust looks behind a link to the abilities", async () => {
  const linked = join(home, "linked");
  git(home, "clone", "--quiet", project, linked);
  git(linked, "config", "user.email", "me@a.invalid");
  // Git has no commit of it in `.agents`.
  await ability("behind", "", linked);
  renameSync(join(linked, ".agents"), join(linked, "shared"));
  commitAs("kim@a.invalid", linked);
  symlinkSync("shared", join(linked, ".agents"));
  expect(trustIn(linked, "behind")).toEqual(refused("behind"));

  const outside = join(home, "outside");
  renameSync(join(linked, "shared"), outside);
  rmSync(join(linked, ".agents"));
  symlinkSync(outside, join(linked, ".agents"));
  expect(trustIn(linked, "mine")).toEqual(refused("mine"));
});

test("trust needs no person without a repository, and on a build server", () => {
  const plain = join(home, "plain");
  cpSync(join(project, FOLDER), join(plain, FOLDER), { recursive: true });
  expect(trustIn(plain, "of-kim")).toBe("trusted");

  expect(trustIn(project, "of-kim", { CI: "true" })).toBe("trusted");
  const agent = { CI: "true", AI_AGENT: "an-agent" };
  expect(trustIn(project, "of-kim", agent)).toEqual(refused("of-kim"));
});

test.skipIf(process.platform === "win32").each([
  ["y", {}, true],
  ["n", {}, false],
  // Codex gives its commands a terminal, and can type in it.
  ["y", { CODEX_THREAD_ID: "1" }, false],
])(
  "a person types %s, with %o",
  async (key, more, isTrusted) => {
    const state = newState();
    let shown = "";
    const suco = Bun.spawn([MAIN, "trust", "of-kim"], {
      cwd: project,
      env: envOf(state, more),
      terminal: {
        data(terminal, data) {
          const before = shown;
          shown += new TextDecoder().decode(data);
          if (
            !before.includes("do you trust it?") &&
            shown.includes("do you trust it?")
          ) {
            terminal.write(key);
          }
        },
      },
    });
    expect(await suco.exited).toBe(isTrusted ? 0 : 1);
    expect(shown.includes("do you trust it?")).toBe(
      !("CODEX_THREAD_ID" in more),
    );
    expect(existsSync(join(state, "suco/trusted"))).toBe(isTrusted);
  },
  20_000,
);
