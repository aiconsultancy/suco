import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { collectionPaths } from "../src/internal/git.ts";
import { PLACES } from "../src/internal/offer.ts";
import {
  commit,
  contract,
  inFolder,
  sayHello,
  scenario,
  write,
} from "./fixtures/own-abilities.ts";

const FOLDER = ".agents/abilities";
const decode = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));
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
const calling = (ability: string) =>
  `description: Made for a test.\nsteps: [{ id: a, run: ${ability} }]\noutput: {}\n`;

scenario(
  "a workflow is an ability in one file, also in a namespace",
  (suco, home) =>
    Effect.gen(function* () {
      yield* write(`${home}/${FOLDER}/laranja`, workflows);
      const greetings = ["Hello 127.0.0.1", "Hello localhost"];
      for (const place of ["", "laranja/"]) {
        const one = suco("run", `${place}greet-hosts`, ...TWO);
        expect(one).toMatchObject({ stderr: "", exitCode: 0 });
        expect(yield* decode(one.stdout)).toEqual({ greetings });
        const both = suco("run", `${place}both`, ...TWO);
        expect(yield* decode(both.stdout)).toEqual({
          all: [greetings, ["Hello 127.0.0.2"]],
        });
      }
      expect(yield* decode(suco("show", "greet-hosts").stdout)).toMatchObject({
        name: "greet-hosts",
        effect: "reads",
      });
      const refused = suco("run", "greet-hosts", "--input", '{"hosts":[1]}');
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

scenario(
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
      expect(suco("run", "both", ...TWO).stderr).toContain("AbilityNotFound");
      const trusted = suco("trust", "both");
      expect(trusted).toMatchObject({ exitCode: 0 });
      expect(yield* decode(trusted.stdout)).toMatchObject({
        abilities: ["both", "greet-hosts", "say-hello"],
      });
      expect(suco("run", "both", ...TWO).stdout).toContain("Hello localhost");

      const place = `${project}/${FOLDER}`;
      yield* write(place, { "say-hello/note.md": "A change." });
      expect(suco("run", "both", ...TWO).stderr).toContain("AbilityNotFound");
      expect(suco("trust", "unknown").stderr).toContain(
        "unknown runs nope, which is not beside it and not in Suco",
      );
      expect(suco("trust", "calls-code").stderr).toContain("runs code");
      expect(suco("trust", "not-yaml").stderr).toContain(
        "not-yaml is not a correct workflow",
      );
    }),
);

scenario(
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
        const refused = suco("trust", ...names);
        expect(refused).toMatchObject({ exitCode: 1, stdout: "" });
        const error = yield* decode(refused.stderr);
        expect(error).toMatchObject({ _tag: "AbilitiesNotAdded" });
        for (const reason of reasons) {
          expect(error).toMatchObject({
            reason: expect.stringContaining(reason),
          });
        }
      }
      const { stdout, stderr } = suco("list", "made", "for", "a", "test");
      expect(yield* decode(stdout)).toEqual([]);
      expect(stderr).toContain("that you do not trust");

      // The one that works stays, until somebody puts the file back or repairs it.
      expect(suco("trust", "greet-hosts").exitCode).toBe(0);
      yield* write(place, {
        "greet-hosts/workflow.yaml": calling("say-hello"),
      });
      expect(suco("trust", "greet-hosts").exitCode).toBe(1);
      yield* write(place, { "greet-hosts/workflow.yaml": GREET_HOSTS });
      expect(suco("run", "greet-hosts", ...TWO)).toMatchObject({
        stderr: expect.not.stringContaining("greet-hosts"),
        exitCode: 0,
      });
    }),
);

scenario("workflows can be shared and added", (suco, home, _, sucoIn) =>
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
    expect(sucoIn(shared, "share")).toMatchObject({ stderr: "", exitCode: 0 });
    expect(suco("add", "./tools", "greet-hosts")).toMatchObject({
      exitCode: 0,
    });
    expect(suco("run", "greet-hosts", ...TWO).stdout).toContain(
      "Hello localhost",
    );
    yield* commit(shared, {
      "abilities/wrong/workflow.yaml": calling("say-hello").replace(
        "Made for a test.",
        "Say hello to nobody at all.",
      ),
    });
    expect(sucoIn(shared, "share").stderr).toContain(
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
