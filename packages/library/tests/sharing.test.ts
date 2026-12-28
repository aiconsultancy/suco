import { expect } from "bun:test";
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { Effect, Schema } from "effect";
import { SharedIndex } from "suco/sharing";
import {
  commit,
  contract,
  greet,
  HELLO,
  inFolder,
  implementation,
  sayHello,
  scenarioHere,
  write,
} from "./fixtures/own-abilities.ts";

const FOLDER = "abilities";
const LICENSE = { LICENSE: "MIT" };
const decodeIndex = Schema.decodeEffect(Schema.fromJsonString(SharedIndex));

/** The text of a contract that other people can choose by its description. */
const described = (id: string, name: string, description: string, more = "") =>
  contract(id, name, more).replace("Made for a test.", description);

scenarioHere(
  "suco share writes an index of abilities that are ready for others",
  (_suco, home, _start, sucoIn) =>
    Effect.gen(function* () {
      const project = `${home}/work`;
      const ready = {
        "_words/en.ts": "export {};",
        "say-hello/run.ts":
          'import "../_words/en.ts";\n' + sayHello["say-hello/run.ts"],
        "say-hello/contract.ts": described(
          "SayHello",
          "say-hello",
          "Say hello to somebody.",
          'secrets: { HELLO_KEY: "a key" },',
        ),
        ...greet,
        "greet/contract.ts": greet["greet/contract.ts"].replace(
          "Made for a test.",
          "Greet with another ability.",
        ),
      };
      yield* commit(project, { ...inFolder(FOLDER, ready), ...LICENSE });

      const shared = yield* sucoIn(`${project}/${FOLDER}`, "share");
      expect(shared).toMatchObject({ stderr: "", exitCode: 0 });
      expect(shared.stdout).toContain("suco-abilities");
      const index = yield* Effect.promise(() =>
        Bun.file(`${project}/abilities.json`).text(),
      );
      const sharedAbility = (name: string, description: string) => ({
        name,
        description,
        effect: "reads" as const,
        secrets: ["HELLO_KEY"],
      });
      expect(yield* decodeIndex(index)).toEqual({
        abilities: [
          sharedAbility("greet", "Greet with another ability."),
          sharedAbility("say-hello", "Say hello to somebody."),
        ],
      });
      yield* commit(
        project,
        inFolder(FOLDER, { "_words/en.ts": 'import "unknown-package";' }),
      );
      expect((yield* sucoIn(project, "share")).stderr).toContain(
        "unknown-package",
      );
    }),
);

const example = (
  name: string,
  description: string,
  code = implementation("Example", HELLO),
) => ({
  [name + "/contract.ts"]: described("Example", name, description),
  [name + "/run.ts"]: code,
});

scenarioHere(
  "suco share says all that is not ready, and then writes nothing",
  (_suco, home, _start, sucoIn) =>
    Effect.gen(function* () {
      const project = `${home}/work`;
      const share = () => sucoIn(project, "share");
      expect((yield* sucoIn(home, "share")).stderr).toContain(
        "has no abilities",
      );

      yield* commit(
        project,
        inFolder(FOLDER, {
          // This one is ready, but the others are not.
          ...example("say-hello", "Say hello to somebody."),
          ...example(
            "broken",
            "It throws at its start.",
            'throw new Error("boom");',
          ),
          ...example("lines", "One line of text.\\nAnd one more."),
          ...example("linked", "It has a link to a file."),
          ...example("npm", "It needs a package of npm.", 'import "left-pad";'),
          ...example("short", "Do it."),
        }),
      );
      symlinkSync("/etc/hostname", `${project}/${FOLDER}/linked/notes.md`);
      const { stdout, stderr, exitCode } = yield* share();
      expect({ stdout, exitCode }).toEqual({ stdout: "", exitCode: 1 });
      for (const problem of [
        "broken: Error: boom",
        "lines: Its description has a line break",
        "linked: It has a link",
        "npm: npm imports left-pad",
        "short: Its description is too short",
        "The repository has no LICENSE",
      ]) {
        expect(stderr).toContain(problem);
      }
      expect(existsSync(`${project}/abilities.json`)).toBe(false);

      mkdirSync(`${project}/license-notes`);
      symlinkSync("nowhere", `${project}/LICENSE.old`);
      expect((yield* share()).stderr).toContain(
        "The repository has no LICENSE",
      );
      yield* write(project, LICENSE);
      for (const name of ["broken", "lines", "linked", "npm"]) {
        rmSync(`${project}/${FOLDER}/${name}`, { recursive: true });
      }
      expect((yield* share()).stderr).not.toContain("LICENSE");

      // Git gives others the link, and not the folder.
      renameSync(`${project}/${FOLDER}`, `${project}/real`);
      symlinkSync("real", `${project}/${FOLDER}`);
      expect((yield* share()).stderr).toContain("abilities is a link");
      expect(existsSync(`${project}/abilities.json`)).toBe(false);
    }),
);
