import { expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { Effect, Schema } from "effect";
import {
  commit,
  contract,
  git,
  greet,
  implementation,
  sayHello,
  scenarioHere,
  write,
} from "./fixtures/own-abilities.ts";

const FOLDER = ".agents/abilities";
const NAME = "publish-github-pages";
const REPOSITORY = "https://github.com/aiconsultancy/suco.git";
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
/** Those in the repository. */
const SETS = readdirSync(
  new URL("../../../abilities", import.meta.url),
).toSorted();

scenarioHere(
  "abilities of Suco are not built in, and a name adds them",
  (suco, home) =>
    Effect.gen(function* () {
      expect((yield* suco("list", NAME)).stdout).not.toContain(NAME);
      const first = yield* suco("add", "github-pages");
      expect(first).toMatchObject({ stderr: "", exitCode: 0 });
      expect(yield* decodeJson(first.stdout)).toEqual({
        repository: REPOSITORY,
        abilities: [NAME],
      });
      expect((yield* suco("list", "static")).stdout).toContain(NAME);
      expect((yield* suco("add", "github-pages", NAME)).exitCode).toBe(0);
      expect((yield* suco("add", "github-pages", "gone")).stderr).toContain(
        `It has no ability gone. It has ${NAME}`,
      );
      expect((yield* suco("add", "github-pages", "git")).stderr).toContain(
        "git is no ability of github-pages. Add them one after the other: suco add github-pages, and then suco add git",
      );

      // The names are the folders in the repository, and nothing else.
      for (const name of ["github-page", "core"]) {
        expect((yield* suco("add", name)).stderr).toContain(
          `Suco has no abilities with the name ${name}. It has ${SETS.join(", ")}. For a folder on this computer, use ./${name}`,
        );
      }
      yield* write(`${home}/${FOLDER}/${NAME}`, { "run.ts": "" });
      expect((yield* suco("add", "github-pages")).stderr).toContain(
        "You changed",
      );
    }),
);

scenarioHere(
  "a name with a version comes from the repository of Suco",
  (suco, home) =>
    Effect.gen(function* () {
      const hub = `${home}/hub/aiconsultancy/suco.git`;
      yield* write(home, {
        ".gitconfig": `[url "${home}/hub/"]\n  insteadOf = https://github.com/\n`,
      });
      const hash = yield* commit(hub, {
        "abilities/hello/say-hello/contract.ts":
          sayHello["say-hello/contract.ts"],
        "abilities/hello/say-hello/run.ts": sayHello["say-hello/run.ts"],
        "abilities/other/bye/contract.ts": contract("Bye", "bye"),
        "abilities/other/bye/run.ts": implementation("Bye", ""),
        ".agents/abilities/build/contract.ts": contract("Build", "build"),
        ".agents/abilities/build/run.ts": implementation("Build", ""),
      });
      git(hub, "tag", "v9.0.0");
      expect(
        yield* decodeJson((yield* suco("add", "hello#v9.0.0")).stdout),
      ).toEqual({
        repository: REPOSITORY,
        commit: hash,
        abilities: ["say-hello"],
      });
      expect(
        (yield* suco("run", "say-hello", "--input", '{"subject":"you"}'))
          .stdout,
      ).toContain("Hello you");
      expect((yield* suco("add", "gone#v9.0.0")).stderr).toContain(
        "It has no abilities",
      );
      expect(readdirSync(`${home}/${FOLDER}`)).toEqual(["say-hello"]);
    }),
);

scenarioHere("a project can have its own copy", (suco, home, _start, sucoIn) =>
  Effect.gen(function* () {
    const project = `${home}/project`;
    yield* write(project, { "src/a.ts": "" });
    git(project, "init", "-q");
    const inProject = (...args: ReadonlyArray<string>) =>
      sucoIn(`${project}/src`, ...args);
    expect(
      yield* decodeJson(
        (yield* inProject("add", "github-pages", "--project")).stdout,
      ),
    ).toEqual({
      repository: REPOSITORY,
      abilities: [NAME],
      next: `Read ${NAME}, and what it imports, in ${project}/${FOLDER}, and then run: suco trust ${NAME}`,
    });
    expect(existsSync(`${home}/${FOLDER}/${NAME}`)).toBe(false);
    expect(
      readFileSync(`${project}/${FOLDER}/${NAME}/.origin.json`, "utf8"),
    ).toContain(REPOSITORY);
    expect((yield* inProject("list")).stdout).not.toContain(NAME);
    expect((yield* inProject("trust", NAME)).exitCode).toBe(0);
    expect((yield* inProject("list")).stdout).toContain(NAME);

    // In a project, abilities have no namespace, also those of other people.
    yield* write(home, {
      ".gitconfig": `[url "${home}/hub/"]\n  insteadOf = https://github.com/\n`,
    });
    yield* commit(`${home}/hub/laranja/tools.git`, { ...sayHello, ...greet });
    expect(
      (yield* inProject("add", "laranja/tools", "--project")).stdout,
    ).toContain("suco trust <name>");
    expect(existsSync(`${project}/${FOLDER}/say-hello/run.ts`)).toBe(true);
    // Nobody has committed the code of other people yet, and only the user can trust it.
    const refused = yield* inProject("trust", "greet");
    expect(refused.stderr).toContain("only the user can trust it");
    expect(yield* decodeJson(refused.stderr)).toMatchObject({
      folders: ["greet", "say-hello"],
    });
    expect((yield* inProject("list")).stdout).not.toContain("greet");
    expect((yield* suco("list")).stdout).not.toContain("say-hello");
  }),
);

scenarioHere(
  "the home folder is no project, because nobody trusts what is there",
  (suco, home, _start, sucoIn) =>
    Effect.gen(function* () {
      git(home, "init", "-q");
      yield* write(home, { "notes/a.md": "" });
      for (const folder of [home, `${home}/notes`]) {
        expect(
          (yield* sucoIn(folder, "add", "github-pages", "--project")).stderr,
        ).toContain("is your home folder, and not a project");
      }
      expect(existsSync(`${home}/${FOLDER}/${NAME}`)).toBe(false);
      expect((yield* suco("add", "github-pages")).exitCode).toBe(0);
      // Without the flag, it does not matter what the project is.
      yield* write(home, { "broken/.git": "gitdir: /gone" });
      expect(
        (yield* sucoIn(`${home}/broken`, "add", "github-pages")).exitCode,
      ).toBe(0);
    }),
);
