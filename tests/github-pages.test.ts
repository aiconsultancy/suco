import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import {
  type Build,
  waitForBuild,
} from "../abilities/github-pages/publish-github-pages/build.ts";
import { here } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

/** A GitHub that keeps the settings of Pages in a file, and has built what is on the branch. */
const GH = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const dir = process.env.FAKES;
const args = process.argv.slice(2);
appendFileSync(dir + "/log", args.join(" ") + "\\n");
const give = (value) => { console.log(JSON.stringify(value)); process.exit(); };
const fail = (text) => { console.error(text); process.exit(1); };
if (args[0] === "repo") give({ nameWithOwner: "laranja/shop" });
const path = args.find((arg) => arg.startsWith("repos/"));
const file = dir + "/pages";
if (path === "repos/laranja/shop/pages") {
  if (args.includes("POST")) {
    if (existsSync(dir + "/plan")) fail("gh: Your current plan does not support GitHub Pages (HTTP 422)");
    writeFileSync(file, JSON.stringify({ html_url: "https://laranja.github.io/shop/", build_type: "legacy", source: { branch: args.find((arg) => arg.startsWith("source[branch]=")).split("=")[1], path: "/" } }));
  }
  if (!existsSync(file)) fail("gh: Not Found (HTTP 404)");
  give(JSON.parse(readFileSync(file, "utf8")));
}
if (path === "repos/laranja/shop/pages/builds/latest") {
  if (existsSync(dir + "/down")) fail("gh: Server Error (HTTP 500)");
  const commit = String(Bun.spawnSync(["git", "--git-dir", dir + "/remote.git", "rev-parse", "gh-pages"]).stdout).trim();
  give(existsSync(dir + "/broken") ? { url: "builds/1", commit, status: "errored", error: { message: "Page build failed." } } : { url: "builds/2", commit, status: "built", error: { message: null } });
}
if (path === "repos/laranja/shop/pages/builds") {
  // The next try is good.
  rmSync(dir + "/broken", { force: true });
  give({ status: "queued" });
}
fail("gh: no " + args.join(" "));
`;

const folder = mkdtempSync(join(tmpdir(), "suco-pages-"));
const shop = join(folder, "shop");
const write = (name: string, text: string) => {
  mkdirSync(dirname(join(folder, name)), { recursive: true });
  writeFileSync(join(folder, name), text);
};
const env = {
  PATH: `${folder}:${process.env["PATH"] ?? ""}`,
  HOME: folder,
  FAKES: folder,
  SUCO_DATA: "memory",
  GIT_CONFIG_NOSYSTEM: "1",
};
const git = (...args: ReadonlyArray<string>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(["git", ...args], {
    cwd: shop,
    env,
  });
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}\n${String(stderr)}`);
  }
  return String(stdout).trim();
};
const inRemote = (...args: ReadonlyArray<string>) =>
  git("--git-dir", join(folder, "remote.git"), ...args);
const suco = async (
  args: ReadonlyArray<string>,
  more: Readonly<Record<string, string>> = {},
) => {
  const { stdout, stderr, exitCode } = await here(args, {
    folder: shop,
    env: {
      PATH: env.PATH,
      HOME: folder,
      FAKES: folder,
      GIT_CONFIG_NOSYSTEM: env.GIT_CONFIG_NOSYSTEM,
      ...more,
    },
  });
  const output: unknown = JSON.parse(String(exitCode === 0 ? stdout : stderr));
  return output;
};
const publish = async (
  site = "dist",
  more: Readonly<Record<string, string>> = {},
) =>
  suco(
    [
      "run",
      "publish-github-pages",
      "--input",
      JSON.stringify({ folder: site }),
    ],
    more,
  );
const filesOf = (ref: string) =>
  inRemote("ls-tree", "-r", "--name-only", ref).split("\n");

const templateFolder = mkdtempSync(join(tmpdir(), "suco-pages-tpl-"));
const templateShop = join(templateFolder, "shop");
const gitIn = (cwd: string, ...args: ReadonlyArray<string>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...env, HOME: templateFolder },
  });
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}\n${String(stderr)}`);
  }
  return String(stdout).trim();
};

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
  rmSync(templateFolder, { recursive: true, force: true });
});

describe("publish-github-pages", () => {
  beforeAll(() => {
    mkdirSync(templateShop, { recursive: true });
    writeFileSync(join(templateShop, ".gitignore"), "dist\n");
    writeFileSync(join(templateShop, "main.ts"), "1");
    gitIn(templateShop, "init", "-q", "-b", "main");
    gitIn(templateShop, "config", "user.name", "Ana");
    gitIn(
      templateShop,
      "config",
      "user.email",
      "1+ana@users.noreply.github.com",
    );
    gitIn(templateShop, "add", ".");
    gitIn(templateShop, "commit", "-qm", "The shop");
    gitIn(
      templateShop,
      "clone",
      "-q",
      "--bare",
      templateShop,
      join(templateFolder, "remote.git"),
    );
    gitIn(templateShop, "remote", "add", "origin", join(folder, "remote.git"));
    Bun.spawnSync([process.execPath, MAIN, "add", "github-pages"], {
      cwd: templateShop,
      env: { ...env, HOME: templateFolder },
    });
  });

  beforeEach(() => {
    rmSync(folder, { recursive: true, force: true });
    cpSync(join(templateFolder, ".agents"), join(folder, ".agents"), {
      recursive: true,
    });
    cpSync(templateShop, shop, { recursive: true });
    cpSync(join(templateFolder, "remote.git"), join(folder, "remote.git"), {
      recursive: true,
    });
    write("gh", GH);
    chmodSync(join(folder, "gh"), 0o755);
    // The user ignores these files everywhere.
    write(".config/git/ignore", "*.map\n");
    write(".config/git/config", "[core]\nautocrlf = true\n");
    write("shop/dist/index.html", "<h1>Shop</h1>");
    write("shop/dist/docs/_a.js", "1");
    write("shop/dist/docs/a.js.map", "{\r\n}");
  });

  test("a folder becomes a site, and the repository of the user stays as it is", async () => {
    const before = git("for-each-ref") + git("count-objects", "-v");
    const first = await publish();
    expect(first).toEqual({
      url: "https://laranja.github.io/shop/",
      commit: inRemote("rev-parse", "gh-pages"),
      changed: true,
    });
    expect(filesOf("gh-pages")).toEqual([
      ".nojekyll",
      "docs/_a.js",
      "docs/a.js.map",
      "index.html",
    ]);
    expect(inRemote("show", "gh-pages:docs/a.js.map")).toBe("{\r\n}");
    expect(git("for-each-ref") + git("count-objects", "-v")).toBe(before);
    expect(git("status", "--porcelain")).toBe("");
    expect(inRemote("log", "-1", "--format=%an %ae %s", "gh-pages")).toBe(
      `Ana 1+ana@users.noreply.github.com Publish the site from ${git("rev-parse", "--short", "HEAD")}`,
    );
    expect(await publish()).toMatchObject({ changed: false });

    // The domain of the site is only on its branch. A file that is gone, is gone there too.
    const other = join(folder, "other");
    git("clone", "-q", "-b", "gh-pages", join(folder, "remote.git"), other);
    write("other/CNAME", "shop.example");
    git("-C", other, "add", ".");
    git(
      "-C",
      other,
      "-c",
      "user.name=B",
      "-c",
      "user.email=b",
      "commit",
      "-qm=d",
    );
    git("-C", other, "push", "-q");
    rmSync(join(shop, "dist/docs"), { recursive: true });
    expect(await publish("dist/")).toMatchObject({ changed: true });
    expect(filesOf("gh-pages")).toEqual([".nojekyll", "CNAME", "index.html"]);
    expect(inRemote("rev-list", "--count", "gh-pages")).toBe("3");
    write("shop/dist/CNAME", "new.example");
    expect(await publish()).toMatchObject({ changed: true });
    expect(inRemote("show", "gh-pages:CNAME")).toBe("new.example");
  }, 60_000);

  test("it also leaves the repository as it is in a hook of Git", async () => {
    const settings = readFileSync(join(shop, ".git/config"), "utf8");
    const index = readFileSync(join(shop, ".git/index"));
    const objects = git("count-objects", "-v");
    const hook = {
      GIT_DIR: join(shop, ".git"),
      GIT_COMMON_DIR: join(shop, ".git"),
      GIT_INDEX_FILE: join(shop, ".git/index"),
      GIT_OBJECT_DIRECTORY: join(shop, ".git/objects"),
      GIT_NAMESPACE: "other",
      GIT_AUTHOR_NAME: "Bo",
      GIT_AUTHOR_EMAIL: "bo@example.com",
      GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
      GIT_COMMITTER_NAME: "Bo",
      GIT_COMMITTER_EMAIL: "bo@example.com",
      GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
    };
    expect(await publish("dist", hook)).toMatchObject({ changed: true });
    expect(git("count-objects", "-v")).toBe(objects);
    const who = inRemote(
      "log",
      "-1",
      "--format=%an %ae %cn %ce %as %cs",
      "gh-pages",
    );
    expect(who).not.toMatch(/Bo|2020/u);
    expect(filesOf("gh-pages")).toContain("index.html");
    expect(readFileSync(join(shop, ".git/config"), "utf8")).toBe(settings);
    expect(readFileSync(join(shop, ".git/index"))).toEqual(index);
  }, 60_000);

  test("in a hook of another repository, the site goes to that of this folder", async () => {
    const other = join(folder, "other");
    git("init", "-q", other);
    git("-C", other, "remote", "add", "origin", join(folder, "nowhere.git"));
    const hook = {
      GIT_DIR: join(other, ".git"),
      GIT_COMMON_DIR: join(other, ".git"),
      GIT_WORK_TREE: other,
      GIT_INDEX_FILE: join(other, ".git/index"),
      GIT_OBJECT_DIRECTORY: join(other, ".git/objects"),
    };
    expect(await publish("dist", hook)).toMatchObject({ changed: true });
    expect(inRemote("log", "-1", "--format=%s", "gh-pages")).toBe(
      `Publish the site from ${git("rev-parse", "--short", "HEAD")}`,
    );
  }, 60_000);

  test("nothing is published if it is not a site, or if GitHub has another one", async () => {
    const refused = (reason: string) => ({
      error: {
        _tag: "SiteNotPublished",
        reason: expect.stringContaining(reason),
      },
    });
    expect(await publish("gone")).toMatchObject(refused("gone"));
    write("shop/empty/docs/index.html", "");
    expect(await publish("empty")).toMatchObject(refused("no index.html"));
    for (const name of [".env", "docs/.Env.local", "docs/.git/config"]) {
      write(`shop/dist/${name}`, "KEY=1");
      expect(await publish()).toMatchObject(refused("must not be public"));
      rmSync(join(shop, "dist", name));
    }
    rmSync(join(shop, "dist/docs/.git"), { recursive: true });
    symlinkSync("../main.ts", join(shop, "dist/main.ts"));
    expect(await publish()).toMatchObject(refused("main.ts is a link"));
    rmSync(join(shop, "dist/main.ts"));
    git("config", "--unset", "user.email");
    expect(await publish()).toMatchObject(refused("no user.email"));
    git("config", "user.email", "");
    expect(await publish()).toMatchObject(refused("no user.email"));
    git("config", "user.email", "1+ana@users.noreply.github.com");
    const url = "https://laranja.github.io/shop/";
    for (const pages of [
      { build_type: "workflow", source: { branch: "gh-pages", path: "/" } },
      { build_type: "legacy", source: { branch: "main", path: "/" } },
      { build_type: "legacy", source: { branch: "gh-pages", path: "/docs" } },
      { source: null },
    ]) {
      write("pages", JSON.stringify({ html_url: url, ...pages }));
      expect(await publish()).toMatchObject(refused("already has a site"));
    }
    expect(inRemote("branch", "--list", "gh-pages")).toBe("");
    expect(readFileSync(join(folder, "log"), "utf8")).not.toContain("POST");
  }, 60_000);

  test("it says so if GitHub does not build the site, or gives none", async () => {
    write("plan", "");
    expect(await publish()).toMatchObject({
      error: {
        _tag: "SiteNotLive",
        commit: inRemote("rev-parse", "gh-pages"),
        reason: expect.stringContaining("does not support GitHub Pages"),
      },
    });
    rmSync(join(folder, "plan"));
    write("down", "");
    expect(await publish()).toMatchObject({
      error: {
        _tag: "SiteNotLive",
        url: "https://laranja.github.io/shop/",
        reason: "gh: Server Error (HTTP 500)",
      },
    });
    rmSync(join(folder, "down"));
    expect(readFileSync(join(folder, "log"), "utf8")).toContain(
      "build_type=legacy",
    );
    write("broken", "");
    write("shop/dist/new.html", "");
    expect(await publish()).toMatchObject({
      error: {
        _tag: "SiteNotLive",
        url: "https://laranja.github.io/shop/",
        commit: inRemote("rev-parse", "gh-pages"),
        reason: "Page build failed.",
      },
    });
    // The files are the same, but that build was not good.
    expect(await publish()).toMatchObject({ changed: false });
  }, 60_000);
});

const build = (
  commit: string | null,
  status: string | null,
  url = commit,
): Build => ({
  url,
  commit,
  status,
  error: { message: null },
});
test.each<
  [
    string,
    ReadonlyArray<Build>,
    looks: number,
    requests: number,
    isNew?: boolean,
  ]
>([
  ["is there", [build("new", "built")], 1, 0],
  ["failed", [build("old", "built"), build("new", "errored")], 2, 0],
  // It works on it for longer than the first looks.
  [
    "is slow",
    [...Array<Build>(20).fill(build("new", "building")), build("new", "built")],
    21,
    0,
  ],
  [
    "is not noticed",
    [...Array<Build>(7).fill(build("old", "built")), build("new", "built")],
    8,
    1,
  ],
  ["never comes", [build(null, null)], 128, 1],
  [
    "failed before, and is good now",
    [
      build("new", "errored", "1"),
      build("new", "errored", "1"),
      build("new", "building", "2"),
      build("new", "built", "2"),
    ],
    4,
    1,
    false,
  ],
  [
    "is good, after an older one that failed",
    [
      ...Array<Build>(7).fill(build("old", "errored")),
      build("new", "built", "old"),
    ],
    8,
    1,
    false,
  ],
])("a build that %s", (_, answers, looks, requests, isNew = true) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const looked = yield* Ref.make(0);
      const requested = yield* Ref.make(0);
      const fiber = yield* Effect.forkChild(
        waitForBuild({
          commit: "new",
          isNew,
          latest: Ref.getAndUpdate(looked, (n) => n + 1).pipe(
            Effect.map((n) => answers[n] ?? answers.at(-1) ?? build("", "")),
          ),
          request: Ref.update(requested, (n) => n + 1),
        }),
      );
      yield* TestClock.adjust("20 minutes");
      expect(yield* Fiber.join(fiber)).toEqual(answers.at(-1) ?? build("", ""));
      expect(yield* Ref.get(looked)).toBe(looks);
      expect(yield* Ref.get(requested)).toBe(requests);
    }).pipe(Effect.provide(TestClock.layer())),
  ),
);
