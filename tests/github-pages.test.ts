import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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
} from "../providers/github/src/publish-github-pages/build.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

/** A GitHub that keeps the settings of Pages in a file, and has built what is on the branch. */
const GH = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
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
  const commit = String(Bun.spawnSync(["git", "-C", dir + "/remote.git", "rev-parse", "gh-pages"]).stdout).trim();
  give(existsSync(dir + "/broken") ? { commit, status: "errored", error: { message: "Page build failed." } } : { commit, status: "built", error: { message: null } });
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
const publish = (site = "dist") => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [
      process.execPath,
      MAIN,
      "run",
      "publish-github-pages",
      "--input",
      JSON.stringify({ folder: site }),
    ],
    { cwd: shop, env },
  );
  const output: unknown = JSON.parse(String(exitCode === 0 ? stdout : stderr));
  return output;
};
const filesOf = (ref: string) =>
  inRemote("ls-tree", "-r", "--name-only", ref).split("\n");

beforeEach(() => {
  rmSync(folder, { recursive: true, force: true });
  write("gh", GH);
  chmodSync(join(folder, "gh"), 0o755);
  // The user ignores these files everywhere.
  write(".config/git/ignore", "*.map\n");
  write("shop/.gitignore", "dist\n");
  write("shop/main.ts", "1");
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Ana");
  git("config", "user.email", "1+ana@users.noreply.github.com");
  git("add", ".");
  git("commit", "-qm", "The shop");
  git("clone", "-q", "--bare", shop, join(folder, "remote.git"));
  git("remote", "add", "origin", join(folder, "remote.git"));
  write("shop/dist/index.html", "<h1>Shop</h1>");
  write("shop/dist/docs/_a.js", "1");
  write("shop/dist/docs/a.js.map", "{}");
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

test("a folder becomes a site, and the repository of the user stays as it is", () => {
  const before = git("for-each-ref") + git("count-objects", "-v");
  const first = publish();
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
  expect(git("for-each-ref") + git("count-objects", "-v")).toBe(before);
  expect(git("status", "--porcelain")).toBe("");
  expect(inRemote("log", "-1", "--format=%an %ae %s", "gh-pages")).toBe(
    `Ana 1+ana@users.noreply.github.com Publish the site from ${git("rev-parse", "--short", "HEAD")}`,
  );
  expect(publish()).toMatchObject({ changed: false });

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
  expect(publish("dist/")).toMatchObject({ changed: true });
  expect(filesOf("gh-pages")).toEqual([".nojekyll", "CNAME", "index.html"]);
  expect(inRemote("rev-list", "--count", "gh-pages")).toBe("3");
  write("shop/dist/CNAME", "new.example");
  expect(publish()).toMatchObject({ changed: true });
  expect(inRemote("show", "gh-pages:CNAME")).toBe("new.example");
}, 60_000);

test("nothing is published if it is not a site, or if GitHub has another one", () => {
  const refused = (reason: string) => ({
    error: {
      _tag: "SiteNotPublished",
      reason: expect.stringContaining(reason),
    },
  });
  expect(publish("gone")).toMatchObject(refused("gone"));
  write("shop/empty/docs/index.html", "");
  expect(publish("empty")).toMatchObject(refused("no index.html"));
  for (const name of [".env", "docs/.env.local", "docs/.git/config"]) {
    write(`shop/dist/${name}`, "KEY=1");
    expect(publish()).toMatchObject(refused("must not be public"));
    rmSync(join(shop, "dist", name));
  }
  rmSync(join(shop, "dist/docs/.git"), { recursive: true });
  const url = "https://laranja.github.io/shop/";
  for (const pages of [
    { build_type: "workflow", source: { branch: "gh-pages", path: "/" } },
    { build_type: "legacy", source: { branch: "main", path: "/" } },
    { build_type: "legacy", source: { branch: "gh-pages", path: "/docs" } },
    { source: null },
  ]) {
    write("pages", JSON.stringify({ html_url: url, ...pages }));
    expect(publish()).toMatchObject(refused("already has a site"));
  }
  expect(inRemote("branch", "--list", "gh-pages")).toBe("");
  expect(readFileSync(join(folder, "log"), "utf8")).not.toContain("POST");
}, 60_000);

test("it says so if GitHub does not build the site, or gives none", () => {
  write("plan", "");
  expect(publish()).toMatchObject({
    error: {
      _tag: "CommandFailed",
      reason: expect.stringContaining("does not support GitHub Pages"),
    },
  });
  rmSync(join(folder, "plan"));
  write("broken", "");
  expect(publish()).toMatchObject({
    error: {
      _tag: "SiteNotLive",
      url: "https://laranja.github.io/shop/",
      commit: inRemote("rev-parse", "gh-pages"),
      reason: "Page build failed.",
    },
  });
}, 60_000);

const build = (commit: string | null, status: string | null): Build => ({
  commit,
  status,
  error: { message: null },
});
test.each<[string, ReadonlyArray<Build>, looks: number, requests: number]>([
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
])("a build that %s", (_, answers, looks, requests) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const looked = yield* Ref.make(0);
      const requested = yield* Ref.make(0);
      const fiber = yield* Effect.forkChild(
        waitForBuild({
          commit: "new",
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
