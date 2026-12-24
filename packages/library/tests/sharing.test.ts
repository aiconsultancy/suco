import { expect, test } from "bun:test";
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
  inFolder,
  live,
  sayHello,
  withAbilities,
  write,
} from "./fixtures/own-abilities.ts";

const FOLDER = "abilities";
const LICENSE = { LICENSE: "MIT" };
const decodeIndex = Schema.decodeEffect(Schema.fromJsonString(SharedIndex));

/** The text of a contract that other people can choose by its description. */
const described = (id: string, name: string, description: string, more = "") =>
  contract(id, name, more).replace("Made for a test.", description);

test(
  "suco share writes an index of abilities that are ready for others",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        const ready = {
          ...sayHello,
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

        const shared = sucoIn(`${project}/${FOLDER}`, "share");
        expect(shared).toMatchObject({ stderr: "", exitCode: 0 });
        expect(shared.stdout).toContain("suco-abilities");
        const index = yield* Effect.promise(() =>
          Bun.file(`${project}/abilities.json`).text(),
        );
        expect(yield* decodeIndex(index)).toEqual({
          abilities: [
            {
              name: "greet",
              description: "Greet with another ability.",
              effect: "reads",
              secrets: ["HELLO_KEY"],
            },
            {
              name: "say-hello",
              description: "Say hello to somebody.",
              effect: "reads",
              secrets: ["HELLO_KEY"],
            },
          ],
        });
      }),
    ),
  60_000,
);

test(
  "suco share says all that is not ready, and then writes nothing",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        expect(sucoIn(home, "share").stderr).toContain("has no abilities");

        yield* commit(
          project,
          inFolder(FOLDER, {
            // This one is ready, but the others are not.
            "say-hello/contract.ts": described(
              "SayHello",
              "say-hello",
              "Say hello to somebody.",
            ),
            "say-hello/live.ts": sayHello["say-hello/live.ts"],
            "broken/contract.ts": described(
              "Broken",
              "broken",
              "It throws at its start.",
            ),
            "broken/live.ts": 'throw new Error("boom");',
            "lines/contract.ts": described(
              "Lines",
              "lines",
              "One line of text.\\nAnd one more.",
            ),
            "lines/live.ts": live(
              "Lines",
              'Effect.succeed(() => Effect.succeed({ result: "" }))',
            ),
            "linked/contract.ts": described(
              "Linked",
              "linked",
              "It has a link to a file.",
            ),
            "linked/live.ts": live(
              "Linked",
              'Effect.succeed(() => Effect.succeed({ result: "" }))',
            ),
            "npm/contract.ts": described(
              "Npm",
              "npm",
              "It needs a package of npm.",
            ),
            "npm/live.ts": 'import "left-pad";',
            "short/contract.ts": described("Short", "short", "Do it."),
            "short/live.ts": live(
              "Short",
              'Effect.succeed(() => Effect.succeed({ result: "" }))',
            ),
          }),
        );
        symlinkSync("/etc/hostname", `${project}/${FOLDER}/linked/notes.md`);
        const { stdout, stderr, exitCode } = sucoIn(project, "share");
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
        expect(sucoIn(project, "share").stderr).toContain(
          "The repository has no LICENSE",
        );
        yield* write(project, LICENSE);
        for (const name of ["broken", "lines", "linked", "npm"]) {
          rmSync(`${project}/${FOLDER}/${name}`, { recursive: true });
        }
        expect(sucoIn(project, "share").stderr).not.toContain("LICENSE");

        // Git gives others the link, and not the folder.
        renameSync(`${project}/${FOLDER}`, `${project}/real`);
        symlinkSync("real", `${project}/${FOLDER}`);
        expect(sucoIn(project, "share").stderr).toContain(
          "abilities is a link",
        );
        expect(existsSync(`${project}/abilities.json`)).toBe(false);
      }),
    ),
  60_000,
);
