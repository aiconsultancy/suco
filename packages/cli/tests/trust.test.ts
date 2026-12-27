import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  contract,
  HELLO,
  implementation,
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
  await Bun.write(`${folder}/run.ts`, implementation("Made", HELLO, imports));
};

beforeAll(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "suco-trust-")));
  project = join(home, "project");
  git(home, "init", "--quiet", "--initial-branch=main", project);
  git(project, "config", "user.email", "me@a.invalid");
  git(project, "config", "log.follow", "true");
  await ability("of-kim", `await Bun.write("${home}/ran", "");`);
  await ability("changed");
  await Bun.write(`${project}/${FOLDER}/_words/en.ts`, "export const a = 1;\n");
  commitAs("kim@a.invalid");
  git(project, "switch", "--quiet", "--create", "branch-of-kim");
  await ability("from-branch");
  commitAs("kim@a.invalid");
  git(project, "switch", "--quiet", "main");
  await ability("mine");
  commitAs("Me@A.invalid");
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
  // Git sets these when it runs a hook.
  GIT_DIR: join(home, "other/.git"),
  GIT_COMMON_DIR: join(home, "other/.git"),
  GIT_OBJECT_DIRECTORY: join(home, "other/.git/objects"),
  ...more,
});
const newState = () => mkdtempSync(join(home, "state-"));

/** What is in the folder of each project. Such a folder itself can be empty. */
const filesIn = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true })
        .map(String)
        .filter((path) => /[\\/]/u.test(path))
        .toSorted()
    : [];

const trustIn = (
  folder: string,
  name: string,
  more: Readonly<Record<string, string>> = {},
  state = newState(),
) => {
  const before = filesIn(join(state, "suco/trusted"));
  const { exitCode, stderr } = Bun.spawnSync([MAIN, "trust", name], {
    cwd: folder,
    env: envOf(state, more),
  });
  const error = String(stderr);
  const after = filesIn(join(state, "suco/trusted"));
  if (exitCode === 0) {
    expect(after).not.toEqual([]);
    return "trusted";
  }
  // The copy that the question was about is gone.
  expect(after).toEqual(before);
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
  // Nobody has said yes to the code of Kim, so it did not run.
  expect(existsSync(join(home, "ran"))).toBe(false);
});

test("trust finds the commits in each folder and environment", () => {
  const inside = join(project, "src");
  mkdirSync(inside);
  expect(trustIn(inside, "of-kim")).toEqual(refused("of-kim"));
  expect(trustIn(inside, "mine")).toBe("trusted");
  // Git then reads a path from the folder that the command runs in, as in a submodule.
  const tree = { GIT_WORK_TREE: project };
  expect(trustIn(inside, "of-kim", tree)).toEqual(refused("of-kim"));
  for (const more of [{ GIT_LITERAL_PATHSPECS: "1" }, { CI: "false" }]) {
    expect(trustIn(project, "of-kim", more)).toEqual(refused("of-kim"));
  }

  const replaced = join(home, "replaced");
  git(home, "clone", "--quiet", project, replaced);
  git(replaced, "config", "user.email", "me@a.invalid");
  // The commit of Kim now looks like the one of the user.
  git(replaced, "replace", "HEAD~1", "HEAD");
  expect(trustIn(replaced, "of-kim")).toEqual(refused("of-kim"));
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

test("an agent can use in its own ability what the user trusts already", async () => {
  const shop = join(home, "shop");
  cpSync(project, shop, { recursive: true });
  const state = newState();
  const agent = { AI_AGENT: "an-agent" };
  const trust = (name: string, more = agent) =>
    trustIn(shop, name, more, state);
  expect(trust("uses-kims")).toEqual(refused("of-kim"));
  // The user has done this.
  expect(trustIn(shop, "of-kim", { CI: "true" }, state)).toBe("trusted");
  expect(trust("uses-kims")).toBe("trusted");
  expect(trust("of-kim")).toBe("trusted");
  // Nobody trusted this one.
  expect(trust("uses-helper")).toEqual(refused("_words"));

  // Suco does not load a copy that an old version made, so this is no trust either.
  const [origin = ""] = filesIn(state).filter((file) =>
    file.endsWith("of-kim/.origin.json"),
  );
  const file = join(state, origin);
  const now = readFileSync(file, "utf8");
  writeFileSync(file, now.replace(/,"imports":\{[^}]*\}/u, ""));
  expect(readFileSync(file, "utf8")).not.toBe(now);
  expect(trust("uses-kims")).toEqual(refused("of-kim"));
  writeFileSync(file, now);
  expect(trust("uses-kims")).toBe("trusted");

  // It is another code now, also if the change is not committed.
  await Bun.write(join(shop, FOLDER, "of-kim/more.ts"), "export {};");
  expect(trust("uses-kims")).toEqual(refused("of-kim"));
  expect(trust("of-kim")).toEqual(refused("of-kim"));
});

const QUESTION = "do you trust it?";
test.skipIf(process.platform === "win32").each([
  ["y", {}, "", "trusted"],
  ["n", {}, "", "You did not confirm it"],
  ["\r", {}, "", "You did not confirm it"],
  ["\u0003", {}, "", "You did not confirm it"],
  // Nobody sees the question.
  ["", {}, "| cat", "only the user can trust it"],
  // Codex gives its commands a terminal, and can type in it.
  ["", { CODEX_THREAD_ID: "1" }, "", "only the user can trust it"],
])(
  "a person types %j, with %o %s",
  async (key, more, pipe, expected) => {
    const state = newState();
    let shown = "";
    const command = `"${MAIN}" trust of-kim ${pipe}`;
    const suco = Bun.spawn(["sh", "-c", command], {
      cwd: project,
      env: envOf(state, more),
      terminal: {
        data(terminal, data) {
          const isAsked = shown.includes(QUESTION);
          shown += new TextDecoder().decode(data);
          if (!isAsked && shown.includes(QUESTION)) {
            terminal.write(key);
          }
        },
      },
    });
    const code = await suco.exited;
    const isTrusted = expected === "trusted";
    expect(shown.includes(QUESTION)).toBe(key !== "");
    expect(filesIn(join(state, "suco/trusted")).length > 0).toBe(isTrusted);
    if (!isTrusted) {
      expect(shown.replaceAll(/\s+/gu, " ")).toContain(expected);
    }
    // The code of a pipe is the one of its last command.
    expect(code).toBe(isTrusted || pipe !== "" ? 0 : 1);
  },
  20_000,
);
