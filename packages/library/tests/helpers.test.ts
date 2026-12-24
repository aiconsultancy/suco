import { expect, test } from "bun:test";
import { existsSync, rmSync, symlinkSync } from "node:fs";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem } from "effect";
import { install, restore, stagingArea } from "../src/internal/add.ts";
import {
  commit,
  contract,
  greet,
  HELLO,
  inFolder,
  live,
  sayHello,
  withAbilities,
  write,
} from "./fixtures/own-abilities.ts";

const hello = live(
  "SayHello",
  HELLO.replace("Hello", "${word}"),
  'import {word} from "../_text/main.ts";',
);
const files = {
  ...sayHello,
  "say-hello/live.ts": hello,
  "_text/main.ts": 'export {word} from "../_words/en.ts";',
  "_words/en.ts": 'export const word="Hi";',
  "_unused/live.ts": 'throw Error("unused")',
};
test(
  "shared helpers stay private and require a coordinated update",
  () =>
    withAbilities({}, (suco, home) =>
      Effect.gen(function* () {
        const source = home + "/shared";
        const first = yield* commit(source, {
          ...files,
          ...greet,
          "other/contract.ts": contract("Other", "other"),
          "other/live.ts": hello.replaceAll("SayHello", "Other"),
        });
        const run = () =>
          suco("run", "greet", "--input", '{"subject":"you"}').stdout;
        const added = suco("add", "./shared#" + first, "greet");
        expect(added.exitCode).toBe(0);
        expect(added.stdout).not.toContain("_text");
        expect(existsSync(home + "/.agents/abilities/_unused")).toBe(false);
        expect(run()).toContain("Hi you");
        expect(suco("add", "./shared", "_words").exitCode).toBe(1);
        expect(suco("add", "./shared").exitCode).toBe(0);
        yield* commit(source, { "_words/en.ts": 'export const word="Hey";' });
        expect(suco("add", "./shared", "greet").stderr).toContain(
          "Include other",
        );
        expect(run()).toContain("Hi you");
        rmSync(home + "/.agents/abilities/_words", { recursive: true });
        expect(suco("add", "./shared", "greet").stderr).toContain(
          "Include other",
        );
        expect(suco("add", "./shared").exitCode).toBe(0);
        expect(run()).toContain("Hey you");
        yield* write(home + "/.agents/abilities", {
          "_words/en.ts": "// Mine",
        });
        expect(suco("add", "./shared").stderr).toContain("You changed");
      }),
    ),
  60_000,
);

test(
  "share validates private imports",
  () =>
    withAbilities({}, (suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = home + "/shared";
        yield* commit(project, {
          LICENSE: "test",
          ...inFolder(".agents/abilities", {
            ...files,
            "say-hello/contract.ts": files["say-hello/contract.ts"].replace(
              "Made for a test.",
              "Say hello to somebody in a test.",
            ),
          }),
        });
        const share = () => sucoIn(project, "share");
        expect(share()).toMatchObject({ exitCode: 0, stderr: "" });
        expect(share().stdout).not.toContain("_text");
        yield* commit(project, {
          ".agents/abilities/_words/en.ts": 'import "unknown-package";',
        });
        expect(share().stderr).toContain("unknown-package");
        expect(suco("add", "./shared").stderr).toContain("unknown-package");
      }),
    ),
  60_000,
);

test(
  "trust covers the shared helpers of an ability",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = home + "/work";
        const change = (path: string, text: string) =>
          write(project + "/.agents/abilities", { [path]: text });
        yield* commit(project, inFolder(".agents/abilities", files));
        const suco = (...args: ReadonlyArray<string>) =>
          sucoIn(project, ...args);
        const run = () =>
          suco("run", "say-hello", "--input", '{"subject":"you"}');

        const trusted = suco("trust", "say-hello");
        expect(trusted).toMatchObject({ exitCode: 0, stderr: "" });
        expect(run()).toMatchObject({
          stdout: expect.stringContaining("Hi you"),
          stderr: "",
        });

        // Only another helper imports this one.
        yield* change("_words/en.ts", 'export const word="Hey";');
        expect(run().stdout).toBe("");
        expect(run().stderr).toContain("then run: suco trust say-hello");
        expect(suco("trust", "say-hello").exitCode).toBe(0);
        expect(run().stdout).toContain("Hey you");

        // Two helpers can import each other.
        yield* change(
          "_words/en.ts",
          'import "../_text/main.ts"; export const word="Yo";',
        );
        expect(run().stdout).toBe("");
        expect(suco("trust", "say-hello").exitCode).toBe(0);
        expect(run().stdout).toContain("Yo you");

        expect(suco("trust", "_words").exitCode).toBe(1);
        rmSync(project + "/.agents/abilities/_words", { recursive: true });
        expect(run().stdout).toBe("");
        expect(suco("trust", "say-hello").exitCode).toBe(1);
      }),
    ),
  60_000,
);

test(
  "trust in an ability does not trust another one that shares a helper",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = home + "/work";
        const other = {
          "other/contract.ts": contract("Other", "other"),
          "other/live.ts": hello.replaceAll("SayHello", "Other"),
        };
        yield* commit(
          project,
          inFolder(".agents/abilities", { ...files, ...other }),
        );
        const suco = (...args: ReadonlyArray<string>) =>
          sucoIn(project, ...args);
        const run = (name: string) =>
          suco("run", name, "--input", '{"subject":"you"}');
        expect(suco("trust", "say-hello", "other").exitCode).toBe(0);
        expect(run("say-hello").stdout).toContain("Hi you");

        yield* write(project + "/.agents/abilities", {
          "_words/en.ts": 'export const word="Hey";',
        });
        const trusted = suco("trust", "other");
        expect(trusted.exitCode).toBe(0);
        // The user has to know which code this is about.
        expect(trusted.stdout).toContain('"_words"');
        expect(run("other").stdout).toContain("Hey you");
        expect(run("say-hello").stdout).toBe("");
        expect(run("say-hello").stderr).toContain("suco trust say-hello");

        symlinkSync(
          home + "/elsewhere.ts",
          project + "/.agents/abilities/_text/link.ts",
        );
        expect(suco("trust", "say-hello").stderr).toContain("_text has a link");
      }),
    ),
  60_000,
);
test("a failed final rename restores earlier helpers and abilities", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const area = yield* stagingArea(home, "example");
    yield* write(home, {
      "_text/main.ts": "old",
      "hello/live.ts": "before",
      [area.path.slice(home.length + 1) + "/_text/main.ts"]: "new",
    });
    const changes = ["_text", "hello"].map((name) => ({
      name,
      target: home + "/" + name,
      replace: true,
    }));
    // All came back, so this is the reason of the failure, and no copy stays.
    const error = yield* install(changes, area).pipe(Effect.flip);
    expect(error._tag).toBe("PlatformError");
    expect(area.retain).toBe(false);
    expect(yield* fs.readFileString(home + "/_text/main.ts")).toBe("old");
    expect(yield* fs.readFileString(home + "/hello/live.ts")).toBe("before");
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test(
  "a private module belongs to its repository and add never runs it",
  () =>
    withAbilities({}, (suco, home) =>
      Effect.gen(function* () {
        yield* write(home, {
          ".gitconfig": `[url "${home}/hub/"]\n  insteadOf = https://github.com/\n`,
        });
        const marker = home + "/ran";
        const source = home + "/hub/fruit/words.git";
        yield* commit(source, {
          ...files,
          "_words/en.ts": `await Bun.write("${marker}",""); export const word="Hi";`,
        });
        expect(suco("add", "fruit/words").exitCode).toBe(0);
        expect(existsSync(marker)).toBe(false);
        expect(
          suco("run", "fruit/say-hello", "--input", '{"subject":"you"}').stdout,
        ).toContain("Hi you");
        expect(existsSync(marker)).toBe(true);
        yield* commit(home + "/hub/fruit/other.git", {
          ...files,
          "_words/en.ts": 'export const word="Bye";',
        });
        expect(suco("add", "fruit/other").stderr).toContain(
          "from https://github.com/fruit/words.git",
        );
        yield* commit(source, {
          "_text/main.ts": 'export * from "../_missing/lang.ts";',
        });
        expect(suco("add", "fruit/words").exitCode).toBe(1);
        expect(
          suco("run", "fruit/say-hello", "--input", '{"subject":"you"}').stdout,
        ).toContain("Hi you");
      }),
    ),
  60_000,
);

test("if no folder can go back, the backups stay", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const backup = yield* Effect.gen(function* () {
      const area = yield* stagingArea(home, "example");
      yield* write(area.path, { "hello.old/a": "original" });
      yield* write(home, { "hello/b": "occupied" });
      const undo = [[area.path + "/hello.old", home + "/hello"]] as const;
      const error = yield* restore(area, undo).pipe(Effect.flip);
      expect(error.message).toContain(area.path);
      return area.path;
    }).pipe(Effect.scoped);
    expect(yield* fs.readFileString(backup + "/hello.old/a")).toBe("original");
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("an occupied destination preserves backups and still restores unrelated folders", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const backup = yield* Effect.gen(function* () {
      const area = yield* stagingArea(home, "example");
      yield* write(area.path, {
        "hello.old/a": "original",
        "other.old/a": "other",
      });
      yield* write(home, { "hello/b": "occupied" });
      const error = yield* restore(area, [
        [area.path + "/hello.old", home + "/hello"],
        [area.path + "/other.old", home + "/other"],
      ]).pipe(Effect.flip);
      expect(error.message).toContain(area.path);
      return area.path;
    }).pipe(Effect.scoped);
    expect(yield* fs.readFileString(backup + "/hello.old/a")).toBe("original");
    expect(yield* fs.readFileString(home + "/hello/b")).toBe("occupied");
    expect(yield* fs.readFileString(home + "/other/a")).toBe("other");
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));
