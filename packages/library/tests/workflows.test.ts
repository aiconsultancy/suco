import { expect, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { Effect, Schema } from "effect";
import { collectionPaths } from "../src/internal/git.ts";
import { PLACES } from "../src/internal/offer.ts";
import {
  commit,
  contract,
  greet,
  HELLO,
  implementation,
  inFolder,
  sayHello,
  scenario,
  scenarioHere,
  write,
} from "./fixtures/own-abilities.ts";

const FOLDER = ".agents/abilities";
const decode = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));
const decodeList = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ name: Schema.String }))),
);
const YOU = ["--input", '{"subject":"you"}'] as const;
const TWO = ["--input", '{"hosts":["127.0.0.1","localhost"]}'] as const;

/** It uses an ability of Suco, and one from the folder next to it. */
const GREET_HOSTS = `
description: Made for a test of workflows.
input:
  hosts: { type: array, items: { type: string } }
steps:
  - id: greetings
    each: { $from: input.hosts }
    as: host
    steps:
      - { id: ping, run: ping-host, with: { host: { $from: host } } }
      - { id: hello, run: say-hello, with: { subject: { $from: ping.host } } }
    output: { $from: hello.result }
output:
  greetings: { $from: greetings }
`;
/** It uses the workflow above. */
const GREET_TWICE = `{
  "description": "Made for a test of workflows.",
  "input": { "hosts": { "type": "array", "items": { "type": "string" } } },
  "steps": [
    { "id": "one", "run": "greet-hosts", "with": { "hosts": { "$from": "input.hosts" } } },
    { "id": "two", "run": "greet-hosts", "with": { "hosts": ["127.0.0.2"] } },
  ],
  "output": { "all": [{ "$from": "one.greetings" }, { "$from": "two.greetings" }] },
}`;
const workflows = {
  ...sayHello,
  // The name of the second comes first in the alphabet.
  "greet-hosts/workflow.yaml": GREET_HOSTS,
  "both/workflow.jsonc": GREET_TWICE,
  // It has code, so this does not count.
  "say-hello/workflow.yaml": "a: [",
};
/** `sayHello`, which also says whose it is. */
const helloOf = (owner: string, imports = "") => ({
  ...sayHello,
  "say-hello/run.ts": implementation(
    "SayHello",
    HELLO.replace("Hello", owner),
    imports,
  ),
});
const calling = (ability: string) =>
  `description: Made for a test.\nsteps: [{ id: a, run: ${ability} }]\noutput: {}\n`;

scenarioHere(
  "a workflow is an ability in one file, also in a namespace",
  (suco, home) =>
    Effect.gen(function* () {
      yield* write(`${home}/${FOLDER}/laranja`, workflows);
      const greetings = ["Hello 127.0.0.1", "Hello localhost"];
      for (const place of ["", "laranja/"]) {
        const one = yield* suco("run", `${place}greet-hosts`, ...TWO);
        expect(one).toMatchObject({ stderr: "", exitCode: 0 });
        expect(yield* decode(one.stdout)).toEqual({ greetings });
        const both = yield* suco("run", `${place}both`, ...TWO);
        expect(yield* decode(both.stdout)).toEqual({
          all: [greetings, ["Hello 127.0.0.2"]],
        });
      }
      expect(
        yield* decode((yield* suco("show", "greet-hosts")).stdout),
      ).toMatchObject({
        name: "greet-hosts",
        effect: "reads",
      });
      const refused = yield* suco(
        "run",
        "greet-hosts",
        "--input",
        '{"hosts":[1]}',
      );
      expect(refused.stderr).toContain("InvalidAbilityInput");
    }),
  workflows,
);

scenario(
  "a workflow that cannot run is left out with the reason",
  (suco) =>
    Effect.gen(function* () {
      const { stdout, stderr } = suco("list", "made", "for", "a", "test");
      expect(yield* decode(stdout)).toHaveLength(3);
      expect(suco("run", "greet-hosts", ...TWO)).toMatchObject({ exitCode: 0 });
      for (const [name, reason] of [
        ["loop-a", "It calls a workflow that calls it, or itself"],
        ["loop-b", "It calls a workflow that calls it, or itself"],
        ["alone", "It calls a workflow that calls it, or itself"],
        ["unknown", 'steps[0].run: there is no ability "nope"'],
        ["wrong", 'steps[0].with: say-hello needs "subject"'],
        ["not-yaml", "Expected"],
        ["two-files", "workflow.yaml and workflow.jsonc are both there"],
      ]) {
        expect(stderr).toContain(`/${name} is left out ${reason}`);
      }
    }),
  {
    ...workflows,
    "loop-a/workflow.yaml": calling("loop-b"),
    "loop-b/workflow.yaml": calling("loop-a"),
    "alone/workflow.yaml": calling("alone"),
    "unknown/workflow.yaml": calling("nope"),
    "wrong/workflow.yaml": calling("say-hello"),
    "not-yaml/workflow.yaml": "a: [",
    "two-files/workflow.yaml": GREET_HOSTS,
    "two-files/workflow.jsonc": GREET_TWICE,
    // Suco has this name, so `greet-hosts` does not call it.
    "ping-host/workflow.yaml": calling("greet-hosts"),
  },
);

scenarioHere(
  "trust of a workflow is trust of all that it calls",
  (_, home, __, sucoIn) =>
    Effect.gen(function* () {
      const project = `${home}/shop`;
      const files = {
        ...workflows,
        "unknown/workflow.yaml": calling("nope"),
        "calls-code/workflow.yaml": calling("code"),
        "not-yaml/workflow.yaml": "a: [",
      };
      yield* commit(project, inFolder(FOLDER, files));
      const suco = (...args: ReadonlyArray<string>) => sucoIn(project, ...args);
      expect((yield* suco("run", "both", ...TWO)).stderr).toContain(
        "AbilityNotFound",
      );
      const trusted = yield* suco("trust", "both");
      expect(trusted).toMatchObject({ exitCode: 0 });
      expect(yield* decode(trusted.stdout)).toMatchObject({
        abilities: ["both", "greet-hosts", "say-hello"],
      });
      expect((yield* suco("run", "both", ...TWO)).stdout).toContain(
        "Hello localhost",
      );

      const place = `${project}/${FOLDER}`;
      yield* write(place, { "say-hello/note.md": "A change." });
      expect((yield* suco("run", "both", ...TWO)).stderr).toContain(
        "AbilityNotFound",
      );
      expect((yield* suco("trust", "unknown")).stderr).toContain(
        "unknown runs nope, which is not beside it and not in Suco",
      );
      expect((yield* suco("trust", "calls-code")).stderr).toContain(
        "runs code",
      );
      expect((yield* suco("trust", "not-yaml")).stderr).toContain(
        "not-yaml is not a correct workflow",
      );
    }),
);

scenarioHere(
  "trust says what is wrong, and trusts nothing of it",
  (_, home, __, sucoIn) =>
    Effect.gen(function* () {
      const project = `${home}/shop`;
      const place = `${project}/${FOLDER}`;
      const files = {
        ...workflows,
        "wrong/workflow.yaml": calling("say-hello"),
        "uses-wrong/workflow.yaml": calling("wrong"),
        "loop/workflow.yaml": calling("loop"),
        "throws/contract.ts": contract("Throws", "throws"),
        "throws/run.ts":
          'throw new Error(`no ${"file"} in ${import.meta.dir}`);',
        "empty/contract.ts": contract("Empty", "empty"),
        "empty/run.ts": "export {};",
      };
      yield* commit(project, inFolder(FOLDER, files));
      const suco = (...args: ReadonlyArray<string>) => sucoIn(project, ...args);
      const needs =
        'wrong does not work: steps[0].with: say-hello needs "subject"';
      for (const [names, reasons] of [
        [["wrong"], [needs]],
        [["greet-hosts", "wrong"], [needs]],
        [["uses-wrong"], [needs, "uses-wrong does not work: steps[0].run"]],
        [["loop"], ["loop does not work: It calls a workflow that calls it"]],
        // It names the file of the project, and not the copy that is gone.
        [
          ["throws"],
          [`throws does not work: Error: no file in ${place}/throws`],
        ],
        [["empty"], ["empty does not work: run.ts must export one ability"]],
      ] as const) {
        const refused = yield* suco("trust", ...names);
        expect(refused).toMatchObject({ exitCode: 1, stdout: "" });
        const error = yield* decode(refused.stderr);
        expect(error).toMatchObject({ _tag: "AbilitiesNotAdded" });
        for (const reason of reasons) {
          expect(error).toMatchObject({
            reason: expect.stringContaining(reason),
          });
        }
      }
      const { stdout, stderr } = yield* suco(
        "list",
        "made",
        "for",
        "a",
        "test",
      );
      expect(yield* decode(stdout)).toEqual([]);
      expect(stderr).toContain("that you do not trust");

      // The one that works stays, until somebody puts the file back or repairs it.
      expect((yield* suco("trust", "greet-hosts")).exitCode).toBe(0);
      yield* write(place, {
        "greet-hosts/workflow.yaml": calling("say-hello"),
      });
      expect((yield* suco("trust", "greet-hosts")).exitCode).toBe(1);
      yield* write(place, { "greet-hosts/workflow.yaml": GREET_HOSTS });
      expect(yield* suco("run", "greet-hosts", ...TWO)).toMatchObject({
        stderr: expect.not.stringContaining("greet-hosts"),
        exitCode: 0,
      });
    }),
);

scenarioHere(
  "abilities of a project use those beside them, and the user keeps the own ones",
  (_, home, __, sucoIn, _program, programIn) =>
    Effect.gen(function* () {
      const project = `${home}/shop`;
      const place = `${project}/${FOLDER}`;
      const suco = (...args: ReadonlyArray<string>) => sucoIn(project, ...args);
      const listed = Effect.gen(function* () {
        const { stdout } = yield* suco("list", "made", "for", "a", "test");
        return (yield* decodeList(stdout)).map(({ name }) => name).toSorted();
      });
      yield* commit(
        project,
        inFolder(FOLDER, {
          ...workflows,
          ...greet,
          ...helloOf("the project", `await Bun.write("${home}/ran", "");`),
        }),
      );
      // Nobody trusts them yet, so the workflow of the project does not get that of the user.
      expect((yield* suco("run", "both", ...TWO)).stderr).toContain(
        "AbilityNotFound",
      );
      expect(yield* listed).toEqual(["greet-hosts", "say-hello"]);
      expect((yield* suco("trust", "both", "greet")).exitCode).toBe(0);
      rmSync(`${home}/ran`, { force: true });

      const both = yield* suco("run", "both", ...TWO);
      expect(yield* decode(both.stdout)).toEqual({
        all: [
          ["the project 127.0.0.1", "the project localhost"],
          ["the project 127.0.0.2"],
        ],
      });
      // Positive control: running this code writes the marker that the checks below look for.
      expect(existsSync(`${home}/ran`)).toBe(true);
      rmSync(`${home}/ran`);
      expect((yield* suco("run", "greet", ...YOU)).stdout).toContain(
        "the project you",
      );
      // The names that the user knows are those of the user.
      expect((yield* suco("run", "say-hello", ...YOU)).stdout).toContain(
        "the user you",
      );
      expect((yield* suco("run", "greet-hosts", ...TWO)).stdout).toContain(
        "the user localhost",
      );
      expect(
        (yield* suco(
          "code",
          `return await tools["say-hello"]({ subject: "you" })`,
        )).stdout,
      ).toContain("the user you");
      expect(yield* listed).toEqual([
        "both",
        "greet",
        "greet-hosts",
        "say-hello",
      ]);
      const hidden = "say-hello (of this project)";
      const uses = [
        { ability: "ping-host", uses: [] },
        { ability: hidden, uses: [] },
      ];
      expect(yield* decode((yield* suco("show", "both")).stdout)).toMatchObject(
        {
          uses: [{ ability: "greet-hosts (of this project)", uses }],
        },
      );
      expect(
        yield* decode((yield* suco("show", "greet-hosts")).stdout),
      ).toMatchObject({
        uses: [{ ability: "ping-host" }, { ability: "say-hello" }],
      });
      // Nobody sees it, but the whole name leads to it, also to what it keeps.
      expect((yield* suco("show", "gone")).stderr).not.toContain("(of");
      expect((yield* suco("run", hidden, ...YOU)).stdout).toContain(
        "the project you",
      );
      expect((yield* suco("state", hidden, "--clear")).exitCode).toBe(0);

      // A change in the project, or in the copy of Suco, stops all that use it.
      const [name] = readdirSync(`${home}/.local/state/suco/trusted`);
      const copy = `${home}/.local/state/suco/trusted/${name}`;
      for (const folder of [place, copy]) {
        const file = `${folder}/say-hello/run.ts`;
        const before = readFileSync(file, "utf8");
        yield* write(folder, { "say-hello/run.ts": `${before}// Changed.` });
        rmSync(`${home}/ran`, { force: true });
        for (const one of ["both", "greet"]) {
          // A fresh process reevaluates run.ts, so a cached import cannot hide a marker.
          const { stderr } = yield* programIn(
            project,
            "run",
            one,
            ...(one === "both" ? TWO : YOU),
          );
          expect(stderr).toContain("AbilityNotFound");
          expect(stderr).toContain(
            "do not trust as they are now: both, greet.",
          );
        }
        expect(existsSync(`${home}/ran`)).toBe(false);
        yield* write(folder, { "say-hello/run.ts": before });
      }
      // So does a copy that does not say what it was, or what it uses.
      const file = `${copy}/say-hello/.origin.json`;
      const origin = readFileSync(file, "utf8");
      for (const broken of ["{", origin.replace(/,"imports":.*\}/u, "}")]) {
        expect(broken).not.toBe(origin);
        writeFileSync(file, broken);
        rmSync(`${home}/ran`, { force: true });
        const { stdout, stderr } = yield* programIn(
          project,
          "run",
          "greet",
          ...YOU,
        );
        expect(stdout).toBe("");
        expect(stderr).toContain("do not trust as they are now: both, greet.");
        expect(existsSync(`${home}/ran`)).toBe(false);
        // The advice in the warning repairs it.
        expect((yield* suco("trust", "greet")).exitCode).toBe(0);
        expect(readFileSync(file, "utf8")).toBe(origin);
      }
      expect((yield* suco("run", "greet", ...YOU)).stdout).toContain(
        "the project you",
      );

      // Without one that uses it, Suco does not run it at all.
      for (const one of ["both", "greet"]) {
        rmSync(`${place}/${one}`, { recursive: true });
      }
      rmSync(`${home}/ran`);
      const other = yield* programIn(project, "run", "say-hello", ...YOU);
      expect(other.stdout).toContain("the user you");
      expect(other.stderr).toContain("have their names: ");
      expect(existsSync(`${home}/ran`)).toBe(false);

      // With the same files in both places, there is nothing to say.
      rmSync(place, { recursive: true });
      yield* write(place, helloOf("the user"));
      expect((yield* suco("run", "say-hello", ...YOU)).stderr).toBe("");
    }),
  { "greet-hosts/workflow.yaml": GREET_HOSTS, ...helloOf("the user") },
);

scenarioHere("workflows can be shared and added", (suco, home, _, sucoIn) =>
  Effect.gen(function* () {
    const shared = `${home}/tools`;
    const files = {
      "greet-hosts/workflow.yaml": GREET_HOSTS,
      ...sayHello,
      "say-hello/contract.ts": sayHello["say-hello/contract.ts"].replace(
        "Made for a test.",
        "Say hello to somebody.",
      ),
    };
    const licence = { LICENSE: "MIT" };
    yield* commit(shared, { ...inFolder("abilities", files), ...licence });
    expect(yield* sucoIn(shared, "share")).toMatchObject({
      stderr: "",
      exitCode: 0,
    });
    expect(yield* suco("add", "./tools", "greet-hosts")).toMatchObject({
      exitCode: 0,
    });
    expect((yield* suco("run", "greet-hosts", ...TWO)).stdout).toContain(
      "Hello localhost",
    );
    yield* commit(shared, {
      "abilities/wrong/workflow.yaml": calling("say-hello").replace(
        "Made for a test.",
        "Say hello to nobody at all.",
      ),
    });
    expect((yield* sucoIn(shared, "share")).stderr).toContain(
      'wrong: steps[0].with: say-hello needs \\"subject\\"',
    );
  }),
);

test("a partial checkout has the workflows", () => {
  const tree = new Set([
    "abilities/flow/workflow.yaml",
    "abilities/other/workflow.jsonc",
    "abilities/none/deep/workflow.yaml",
    "abilities/none/workflow.yml",
    "abilities/none/workflow.yaml/a",
  ]);
  expect(collectionPaths(tree, PLACES).folders).toEqual(
    new Set(["abilities/flow", "abilities/other"]),
  );
});
