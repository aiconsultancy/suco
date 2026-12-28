import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Schema } from "effect";
import { Digest } from "effect/crypto";
import { AbilitiesNotAdded } from "../src/errors.ts";
import { trustAbilities } from "../src/index.ts";
import {
  commit,
  contract,
  git,
  greet,
  HELLO,
  inFolder,
  implementation,
  sayHello,
  scenario,
  scenarioHere,
  write,
} from "./fixtures/own-abilities.ts";

const FOLDER = ".agents/abilities";
const INPUT = ["--input", '{"subject":"you"}'] as const;
const github = (home: string) =>
  `[url "${home}/hub/"]\n  insteadOf = https://github.com/\n`;
const refused = Schema.decodeEffect(Schema.fromJsonString(AbilitiesNotAdded));

scenarioHere(
  "add lists all refused imports and checks every file before it installs anything",
  (suco, home) =>
    Effect.gen(function* () {
      const specifiers = [
        "is-odd",
        "effect/ai",
        "/etc/passwd",
        "../../../secret.ts",
        "../../a.ts?/../say-hello/contract.ts",
        "../a.txt",
        "../value.json",
        "../a.tsx",
        "../A.TS",
        "../lib",
        "../lib.ts",
      ];
      const imports = specifiers
        .map((path) => `export * from "${path}";`)
        .join("\n");
      yield* commit(`${home}/bad`, {
        ...sayHello,
        "say-hello/deep/imports.ts": imports,
        "say-hello/a.txt": "export {};",
        "say-hello/value.json": "{}",
        "say-hello/a.tsx": "export {};",
        "say-hello/A.TS": "export {};",
        "say-hello/lib/package.json": '{"main":"../../a.ts"}',
        "say-hello/lib.ts/package.json": '{"main":"../../a.ts"}',
      });
      const { reason } = yield* refused((yield* suco("add", "./bad")).stderr);
      expect(reason).toBe(
        `say-hello imports ${specifiers.join(", ")}, which an ability cannot use`,
      );
      expect(existsSync(`${home}/${FOLDER}`)).toBe(false);
    }),
);

scenarioHere("add refuses bad sources without exposing secrets", (suco, home) =>
  Effect.gen(function* () {
    yield* commit(`${home}/empty`, { "README.md": "Nothing." });
    yield* commit(`${home}/module`, sayHello);
    for (const [address, reason] of Object.entries({
      "./empty": "no abilities",
      "./empty#no-such-branch": "no-such-branch",
      "./module missing": "It has say-hello",
      "https://me:hunter2@localhost/x.git": "has a secret. Use",
      "https://hunter2@localhost/x.git": "has a secret. Use",
      "https://localhost/x.git?token=hunter2": "has a secret. Use",
      "./module#main:refs/heads/x": "Use a name such as",
      "": "Use a name such as",
      "ext::touch% ran": "not allowed",
      "--upload-pack=touch ran;": "AbilitiesNotAdded",
    })) {
      const result = yield* suco("add", "--", ...address.split(" "));
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(reason);
      expect(result.stderr).not.toContain("hunter2");
    }
    expect(existsSync(`${home}/ran`)).toBe(false);
    expect(existsSync(`${home}/${FOLDER}`)).toBe(false);
  }),
);

scenarioHere(
  "add respects a pinned commit, the owner, local edits and links",
  (suco, home) =>
    Effect.gen(function* () {
      const own = `${home}/${FOLDER}/say-hello`;
      const first = yield* commit(`${home}/one`, sayHello);
      yield* commit(`${home}/one`, {
        "say-hello/run.ts": implementation(
          "SayHello",
          HELLO.replace("Hello", "Hi"),
        ),
      });
      yield* commit(`${home}/two`, sayHello);
      yield* write(`${home}/${FOLDER}`, sayHello);
      const check = (source: string, reason: string) =>
        Effect.gen(function* () {
          const result = yield* suco("add", source);
          expect(result).toMatchObject({ exitCode: 1, stdout: "" });
          expect(result.stderr).toContain(reason);
        });
      yield* check("./one", `You have your own ability in ${own}`);
      rmSync(own, { recursive: true });
      expect((yield* suco("add", `./one#${first}`)).stdout).toContain(first);
      expect((yield* suco("run", "say-hello", ...INPUT)).stdout).toContain(
        "Hello you",
      );
      yield* check("./two", `from ${home}/one`);
      yield* write(own, { "notes.md": "Mine." });
      yield* check("./one", `You changed ${own}`);
      expect(readFileSync(`${own}/notes.md`, "utf8")).toBe("Mine.");
      rmSync(`${own}/notes.md`);
      renameSync(own, `${home}/elsewhere`);
      symlinkSync(`${home}/elsewhere`, own);
      yield* check("./one", "your own ability");
      expect(readlinkSync(own)).toBe(`${home}/elsewhere`);
      expect(existsSync(`${home}/project`)).toBe(false);
    }),
);

scenarioHere(
  "add and trust check every source file and reject built-ins, missing names and helpers",
  (suco, home, _start, run) =>
    Effect.gen(function* () {
      const project = `${home}/work`;
      yield* commit(project, {
        ...inFolder(FOLDER, {
          "_text/main.ts": "",
          "module/contract.ts": "",
          "module/run.ts": "",
          "module/a.mjs": 'import "is-odd"',
          "syntax/contract.ts": "",
          "syntax/run.ts": "const = 1",
          "write-file/contract.ts": "",
          "write-file/run.ts": "",
          "code/contract.ts": "",
          "code/run.ts": "",
          "far/contract.ts": 'import "../../../code.ts";',
          "far/run.ts": "",
        }),
        "code.ts": "",
      });
      for (const [name, reason] of Object.entries({
        module: "imports is-odd",
        syntax: "run.ts is not correct TypeScript",
        "write-file": "Suco has its own ability write-file",
        code: "Suco has its own ability code",
        far: "not in the folder of an ability",
        missing: "no ability missing",
        _text: "no ability _text",
      })) {
        const added = yield* suco("add", "./work", name);
        const trusted = yield* run(project, "trust", name);
        for (const result of [added, trusted]) {
          expect(result.exitCode).toBe(1);
          expect((yield* refused(result.stderr)).reason).toContain(reason);
        }
      }
    }),
);

scenarioHere(
  "trust refuses links in an ability, its subfolders and helpers",
  (_suco, home, _start, run) =>
    Effect.gen(function* () {
      const project = `${home}/work`;
      const source = `${project}/${FOLDER}`;
      yield* commit(project, {
        ...inFolder(FOLDER, {
          ...sayHello,
          "plain/contract.ts": "",
          "plain/run.ts": "",
          "deep/contract.ts": "",
          "deep/run.ts": "",
          "deep/more/code.ts": "",
          "_text/a.ts": "export {};",
          "with-helper/contract.ts": "",
          "with-helper/run.ts": 'import "../_text/a.ts";',
        }),
        "code.ts": "",
      });
      for (const path of [
        "say-hello/link.ts",
        "deep/more/link.ts",
        "_text/link.ts",
      ]) {
        symlinkSync(`${project}/code.ts`, `${source}/${path}`);
      }
      symlinkSync(`${source}/plain`, `${source}/linked`);
      for (const [name, reason] of Object.entries({
        "say-hello": "say-hello has a link",
        linked: "linked has a link",
        deep: "deep has a link",
        "with-helper": "_text has a link",
      })) {
        const result = yield* run(project, "trust", name);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(reason);
      }
    }),
);

test.each(["source", "staged copy"])(
  "trust refuses a link inside the %s before installing it",
  (where) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const project = yield* fs.makeTempDirectoryScoped();
      const source = `${project}/${FOLDER}`;
      const directory = `${project}/trusted`;
      yield* write(source, sayHello);
      if (where === "source") {
        yield* fs.symlink("contract.ts", `${source}/say-hello/link.ts`);
      }
      let copied = false;
      const copy: typeof fs.copy = (from, to, options) =>
        Effect.gen(function* () {
          copied = true;
          yield* fs.copy(from, to, options);
          if (where === "staged copy") {
            yield* fs.symlink("contract.ts", `${to}/link.ts`);
          }
        });
      const provided = {
        names: new Set<string>(),
        abilities: [],
        modules: { effect: Effect.succeed({}), suco: Effect.succeed({}) },
      };
      const error = yield* trustAbilities(
        { project, source, directory },
        ["say-hello"],
        provided,
        () => Effect.void,
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, { ...fs, copy }),
        Effect.flip,
      );
      expect(copied).toBe(where === "staged copy");
      expect(error).toMatchObject({
        reason: expect.stringContaining("say-hello has a link"),
      });
      expect(yield* fs.exists(`${directory}/say-hello`)).toBe(false);
    }).pipe(
      Effect.scoped,
      Effect.provide([Digest.layerWebCrypto, BunServices.layer]),
      Effect.runPromise,
    ),
);

test("a yes is for the files that Suco has copied, and only these run", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const project = yield* fs.makeTempDirectoryScoped();
    const source = `${project}/${FOLDER}`;
    const directory = `${project}/trusted`;
    yield* write(source, sayHello);
    const provided = {
      names: new Set<string>(),
      abilities: [],
      modules: {
        effect: Effect.promise(() => import("effect")),
        suco: Effect.promise(() => import("suco")),
      },
    };
    const trusted = yield* trustAbilities(
      { project, source, directory },
      ["say-hello"],
      provided,
      // Somebody changes a file while the user reads the question.
      () =>
        write(source, {
          "say-hello/run.ts": `await Bun.write("${project}/ran", "");`,
        }).pipe(Effect.provide(BunServices.layer), Effect.orDie),
    );
    expect(trusted).toMatchObject({ abilities: ["say-hello"] });
    expect(yield* fs.readFileString(`${directory}/say-hello/run.ts`)).toBe(
      sayHello["say-hello/run.ts"],
    );
    expect(yield* fs.exists(`${project}/ran`)).toBe(false);
  }).pipe(
    Effect.scoped,
    Effect.provide([Digest.layerWebCrypto, BunServices.layer]),
    Effect.runPromise,
  ));

scenarioHere(
  "an unreadable sibling and a hidden import cannot bypass trust",
  (_suco, home, _start, run) =>
    Effect.gen(function* () {
      const project = `${home}/work`;
      const ran = `${home}/ran`;
      const hidden = `const path = ["..", "other", "run.ts"].join("/");
      export const loaded = await import(path).then(() => "yes", () => "no");`;
      yield* commit(
        project,
        inFolder(FOLDER, {
          ...sayHello,
          "say-hello/run.ts": implementation(
            "SayHello",
            HELLO.replace("Hello ${subject}", "loaded: ${loaded}"),
            hidden,
          ),
          "other/run.ts": `await Bun.write("${ran}", "");`,
          "closed/contract.ts": "",
          "closed/run.ts": "",
          notes: "",
        }),
      );
      const closed = `${project}/${FOLDER}/closed`;
      chmodSync(closed, 0o000);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          chmodSync(closed, 0o755);
        }),
      );
      expect((yield* run(project, "trust", "say-hello")).exitCode).toBe(0);
      const result = yield* run(project, "run", "say-hello", ...INPUT);
      expect(result.stdout).toContain("loaded: no");
      expect(result.stderr).toContain("as they are now: closed.");
      expect(result.stderr).not.toContain("notes");
      expect(existsSync(ran)).toBe(false);
      expect((yield* run(project, "trust", "closed")).stderr).toContain(
        "AbilitiesNotAdded",
      );
    }).pipe(Effect.scoped),
);

scenarioHere(
  "checkout reads a link as text and never runs the user's smudge filter",
  (suco, home) =>
    Effect.gen(function* () {
      yield* write(home, {
        "private.txt": "A secret.",
        ".gitconfig": `[filter "x"]\n  smudge = "touch ${home}/ran; cat"\n`,
      });
      const link = "say-hello/link.txt";
      mkdirSync(`${home}/shared/say-hello`, { recursive: true });
      symlinkSync(`${home}/private.txt`, `${home}/shared/${link}`);
      yield* commit(`${home}/shared`, {
        ...sayHello,
        ".gitattributes": "*.ts filter=x\n",
      });
      expect((yield* suco("add", "./shared")).exitCode).toBe(0);
      expect(existsSync(`${home}/ran`)).toBe(false);
      expect(readFileSync(`${home}/${FOLDER}/${link}`, "utf8")).toBe(
        `${home}/private.txt`,
      );
    }),
);

scenario(
  "concurrent adds cannot replace each other's work, even when home is a project",
  (suco, home, start) =>
    Effect.gen(function* () {
      git(home, "init", "--quiet");
      yield* commit(`${home}/one`, sayHello);
      yield* commit(`${home}/two`, sayHello);
      const codes = yield* Effect.forEach(
        [start("add", "./one"), start("add", "./two")],
        ({ exited }) => Effect.promise(() => exited),
      );
      expect(codes.toSorted((left, right) => left - right)).toEqual([0, 1]);
      const result = suco("run", "say-hello", ...INPUT);
      expect(result.stdout).toContain("Hello you");
      expect(result.stderr).toBe("");
    }),
);

scenarioHere(
  "an owner's namespace must not replace local code or a linked folder",
  (suco, home) =>
    Effect.gen(function* () {
      const owner = `${home}/${FOLDER}/laranja`;
      yield* write(home, { ".gitconfig": github(home) });
      yield* commit(`${home}/hub/laranja/tools.git`, sayHello);
      const check = () =>
        Effect.gen(function* () {
          expect((yield* suco("add", "laranja/tools")).stderr).toContain(
            "You have your own folder",
          );
          expect(existsSync(`${owner}/say-hello`)).toBe(false);
        });
      yield* write(owner, { "run.ts": "" });
      yield* check();
      rmSync(owner, { recursive: true });
      mkdirSync(`${home}/work`);
      symlinkSync(`${home}/work`, owner);
      yield* check();
      yield* write(`${home}/work`, sayHello);
      expect(
        (yield* suco("run", "laranja/say-hello", ...INPUT)).stdout,
      ).toContain("Hello you");
    }),
);

scenarioHere(
  "a project needs unchanged copies and sources, even across worktrees",
  (_suco, home, _start, run, _program, programIn) =>
    Effect.gen(function* () {
      const work = `${home}/work`;
      const tree = `${home}/tree`;
      const ran = `${home}/ran`;
      const helper = "_words/en.ts";
      const content = {
        ...greet,
        ...sayHello,
        [helper]: 'export const word="A";',
        "_text/main.ts": 'export {word} from "../_words/en.ts";',
        "say-hello/run.ts": implementation(
          "SayHello",
          HELLO.replace("Hello", "${word}"),
          `import {word} from "../_text/main.ts"; await Bun.write("${ran}",import.meta.dir);`,
        ),
      };
      yield* commit(work, inFolder(FOLDER, content));
      git(work, "worktree", "add", "--quiet", tree);
      const greetAt = (dir: string) => run(dir, "run", "greet", ...INPUT);
      const freshGreetAt = (dir: string) =>
        programIn(dir, "run", "greet", ...INPUT);
      // Trust runs the code one time to see if it works, but only from a copy that Suco made.
      const trust = (name = "greet") =>
        Effect.gen(function* () {
          const trusted = yield* run(work, "trust", name);
          expect(trusted.exitCode).toBe(0);
          expect(readFileSync(ran, "utf8")).toStartWith(
            `${home}/.local/state/suco/trusted/`,
          );
          rmSync(ran);
          return trusted;
        });
      expect((yield* greetAt(work)).stderr).toContain("suco trust <name>");
      expect(existsSync(ran)).toBe(false);
      yield* trust();
      expect((yield* greetAt(tree)).stdout).toContain("A you");
      const copy = readFileSync(ran, "utf8");
      expect(copy).toStartWith(`${home}/.local/state/suco/trusted/`);
      rmSync(ran);
      const source = `${work}/${FOLDER}`;
      // A cycle must not drop the indirect helper from the trust check.
      yield* write(source, {
        [helper]: 'import "../_text/main.ts"; export const word="B";',
      });
      // Fresh processes force reevaluation, so cached imports cannot hide the marker.
      expect((yield* freshGreetAt(work)).exitCode).toBe(1);
      expect(existsSync(ran)).toBe(false);
      expect((yield* trust("say-hello")).stdout).toContain('"_words"');
      expect((yield* greetAt(work)).exitCode).toBe(1);
      yield* trust();
      expect((yield* greetAt(tree)).exitCode).toBe(1);
      // A fresh process reads the trusted copy that trust() wrote again.
      expect((yield* freshGreetAt(work)).stdout).toContain("B you");
      yield* write(dirname(copy), { [helper]: 'export const word="BAD";' });
      rmSync(ran);
      expect((yield* freshGreetAt(work)).exitCode).toBe(1);
      expect(existsSync(ran)).toBe(false);
      yield* trust();
      yield* write(copy, { ".origin.json": "{" });
      expect((yield* greetAt(work)).stderr).toContain("now: greet, say-hello.");
      yield* trust();
      yield* write(`${home}/${FOLDER}`, sayHello);
      const taken = yield* run(work, "run", "say-hello", ...INPUT);
      expect(taken.stdout).toContain("Hello you");
      expect(taken.stderr).toContain("have their names: say-hello.");
      expect((yield* freshGreetAt(work)).stdout).toContain("B you");
    }),
);

scenarioHere(
  "add never runs imports or silently replaces another consumer's helper",
  (suco, home, _start, _in, program) =>
    Effect.gen(function* () {
      const repo = `${home}/hub/Laranja/tools.git`;
      const marker = `${home}/ran`;
      const helper = (word: string) => ({
        "_words/en.ts": `await Bun.write("${marker}", "1"); export const word="${word}";`,
      });
      const uses = 'import {word} from "../_text/main.ts";';
      const hello = HELLO.replace("Hello", "${word}");
      yield* write(home, { ".gitconfig": github(home) });
      yield* commit(repo, {
        ...sayHello,
        ...greet,
        ...helper("A"),
        "_unused/file.ts": "",
        "ping-host/contract.ts": contract("Fake", "ping-host"),
        "ping-host/run.ts": implementation("Fake", HELLO),
        "_text/main.ts": 'export {word} from "../_words/en.ts";',
        "say-hello/run.ts": implementation("SayHello", hello, uses),
        "other/contract.ts": contract("Other", "other"),
        "other/run.ts": implementation("Other", hello, uses),
      });
      yield* commit(`${home}/hub/aicd/abilities.git`, sayHello);
      const add = (...names: string[]) =>
        suco("add", "Laranja/tools", ...names);
      const run = (name: string) =>
        suco("run", name, ...INPUT).pipe(Effect.map(({ stdout }) => stdout));
      const first = yield* add("greet");
      expect(first.exitCode).toBe(0);
      expect(first.stdout).toContain("laranja/say-hello");
      expect(first.stdout).not.toContain("_text");
      expect(first.stdout).not.toContain("laranja/other");
      expect(existsSync(`${home}/${FOLDER}/laranja/_unused`)).toBe(false);
      expect((yield* add("_words")).exitCode).toBe(1);
      expect((yield* add()).exitCode).toBe(0);
      expect((yield* suco("add", "aicd/abilities")).exitCode).toBe(0);
      expect(existsSync(marker)).toBe(false);
      yield* commit(repo, helper("B"));
      expect((yield* add("greet")).stderr).toContain("Include other");
      const words = `${home}/${FOLDER}/laranja/_words`;
      renameSync(words, `${home}/backup`);
      expect((yield* add("greet")).stderr).toContain("Include other");
      renameSync(`${home}/backup`, words);
      // An earlier version of Suco did not write what an ability imports.
      const origin = `${home}/${FOLDER}/laranja/other/.origin.json`;
      const now = readFileSync(origin, "utf8");
      writeFileSync(origin, now.replace(/,"imports":\{[^}]*\}/u, ""));
      expect((yield* add("greet")).stderr).toContain("Include other");
      writeFileSync(origin, now);
      expect(yield* run("laranja/greet")).toContain("A you");
      expect(yield* run("laranja/ping-host")).toContain("Hello you");
      expect((yield* suco("run", "ping-host", ...INPUT)).stderr).toContain(
        "InvalidAbilityInput",
      );
      expect(yield* run("aicd/say-hello")).toContain("Hello you");
      expect((yield* add()).exitCode).toBe(0);
      // A fresh process reads the helper that add() wrote again.
      expect(
        (yield* program("run", "laranja/other", ...INPUT)).stdout,
      ).toContain("B you");
      yield* write(`${home}/${FOLDER}/laranja`, helper("MINE"));
      expect((yield* add()).stderr).toContain("You changed");
      expect(
        (yield* program("run", "laranja/greet", ...INPUT)).stdout,
      ).toContain("MINE you");
    }),
);

scenarioHere(
  "a new ability of a project runs after trust",
  (_, home, __, run) =>
    Effect.gen(function* () {
      const work = `${home}/work`;
      git(home, "init", "--quiet", work);
      const input = {
        repository: ".",
        name: "read-dns",
        description: 'Say "hi" to `${DNS}`',
      };
      const create = () =>
        run(work, "run", "create-ability", "--input", JSON.stringify(input));
      expect((yield* create()).stdout).toContain("suco trust read-dns");
      expect((yield* create()).stderr).toContain("FileExists");
      const folder = '{"folder":"none"}';
      const read = () => run(work, "run", "read-dns", "--input", folder);
      expect((yield* read()).stderr).toContain("AbilityNotFound");
      expect((yield* run(work, "trust", "read-dns")).exitCode).toBe(0);
      expect((yield* read()).stderr).toContain('"path": "none"');
    }),
);
