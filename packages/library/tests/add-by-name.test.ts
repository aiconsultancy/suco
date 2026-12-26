import { expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { Effect, Schema } from "effect";
import {
  commit,
  contract,
  git,
  live,
  sayHello,
  scenario,
  write,
} from "./fixtures/own-abilities.ts";

const FOLDER = ".agents/abilities";
const NAME = "publish-github-pages";
const REPOSITORY = "https://github.com/aiconsultancy/suco.git";
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const SETS = readdirSync(new URL("../../../abilities", import.meta.url));

scenario(
  "abilities of Suco are not built in, and a name adds them",
  (suco, home) =>
    Effect.gen(function* () {
      expect(suco("list", NAME).stdout).not.toContain(NAME);
      const first = suco("add", "github-pages");
      expect(first).toMatchObject({ stderr: "", exitCode: 0 });
      expect(yield* decodeJson(first.stdout)).toEqual({
        repository: REPOSITORY,
        abilities: [NAME],
      });
      expect(suco("list", "static").stdout).toContain(NAME);
      expect(suco("add", "github-pages", NAME).exitCode).toBe(0);
      expect(suco("add", "github-pages", "gone").stderr).toContain(
        `It has no ability gone. It has ${NAME}`,
      );

      // The names are the folders in the repository, and nothing else.
      for (const name of ["github-page", "core"]) {
        expect(suco("add", name).stderr).toContain(
          `Suco has no abilities with the name ${name}. It has ${SETS.join(", ")}`,
        );
      }
      yield* write(`${home}/${FOLDER}/${NAME}`, { "live.ts": "" });
      expect(suco("add", "github-pages").stderr).toContain("You changed");
    }),
);

scenario(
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
        "abilities/hello/say-hello/live.ts": sayHello["say-hello/live.ts"],
        "abilities/other/bye/contract.ts": contract("Bye", "bye"),
        "abilities/other/bye/live.ts": live("Bye", ""),
        ".agents/abilities/build/contract.ts": contract("Build", "build"),
        ".agents/abilities/build/live.ts": live("Build", ""),
      });
      git(hub, "tag", "v9.0.0");
      expect(yield* decodeJson(suco("add", "hello#v9.0.0").stdout)).toEqual({
        repository: REPOSITORY,
        commit: hash,
        abilities: ["say-hello"],
      });
      expect(
        suco("run", "say-hello", "--input", '{"subject":"you"}').stdout,
      ).toContain("Hello you");
      expect(suco("add", "gone#v9.0.0").stderr).toContain(
        "It has no abilities",
      );
      expect(readdirSync(`${home}/${FOLDER}`)).toEqual(["say-hello"]);
    }),
);

scenario("a project can have its own copy", (suco, home, _start, sucoIn) =>
  Effect.gen(function* () {
    const project = `${home}/project`;
    yield* write(project, { "src/a.ts": "" });
    git(project, "init", "-q");
    const inProject = (...args: ReadonlyArray<string>) =>
      sucoIn(`${project}/src`, ...args);
    expect(
      yield* decodeJson(inProject("add", "github-pages", "--project").stdout),
    ).toEqual({
      repository: REPOSITORY,
      abilities: [NAME],
      next: `Read their files, and then run: suco trust ${NAME}`,
    });
    expect(existsSync(`${home}/${FOLDER}/${NAME}`)).toBe(false);
    expect(
      readFileSync(`${project}/${FOLDER}/${NAME}/.origin.json`, "utf8"),
    ).toContain(REPOSITORY);
    expect(inProject("list").stdout).not.toContain(NAME);
    expect(inProject("trust", NAME).exitCode).toBe(0);
    expect(inProject("list").stdout).toContain(NAME);

    // In a project, abilities have no namespace, also those of other people.
    yield* write(home, {
      ".gitconfig": `[url "${home}/hub/"]\n  insteadOf = https://github.com/\n`,
    });
    yield* commit(`${home}/hub/laranja/tools.git`, sayHello);
    expect(inProject("add", "laranja/tools", "--project").stdout).toContain(
      "suco trust say-hello",
    );
    expect(existsSync(`${project}/${FOLDER}/say-hello/live.ts`)).toBe(true);
    expect(suco("list").stdout).not.toContain("say-hello");
  }),
);
