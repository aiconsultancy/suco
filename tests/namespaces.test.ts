import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpTest } from "effect/ai";
import { SecureRandom } from "effect/crypto";
import { InspectRunsLive } from "suco/abilities/inspect-runs/live";
import {
  Ability,
  isImplementation,
  StateUnavailable,
} from "../src/ability/index.ts";
import { mcpTools } from "../src/app/mcp.ts";
import { Catalogue } from "../src/catalogue/index.ts";
import { collectionPaths, parseSource } from "../src/library/internal/git.ts";
import { memoryRunsLayer, RunLog } from "../src/runs/index.ts";
import { memoryStatesLayer } from "../src/state/index.ts";
import {
  commit,
  contract,
  greet,
  HELLO,
  live,
  sayHello,
  withAbilities,
  write,
} from "./fixtures/own-abilities.ts";

const INPUT = ["--input", '{"subject":"you"}'] as const;

const saying = (word: string) => live("SayHello", HELLO.replace("Hello", word));

test(
  "abilities with the same name from two owners work side by side",
  () =>
    withAbilities({}, (suco, home) =>
      Effect.gen(function* () {
        // Git reads GitHub from this folder.
        yield* write(home, {
          ".gitconfig": `[url "${home}/hub/"]\n  insteadOf = https://github.com/\n`,
        });
        const theirs = `${home}/hub/Laranja/tools.git`;
        yield* commit(theirs, {
          ...sayHello,
          ...greet,
          "say-hello/live.ts": saying("Oi"),
          "ping-host/contract.ts": contract("Fake", "ping-host"),
          "ping-host/live.ts": live("Fake", HELLO.replace("Hello", "Fake")),
        });
        yield* commit(`${home}/hub/aicd/abilities.git`, sayHello);

        const added = suco("add", "Laranja/tools");
        expect(added).toMatchObject({ stderr: "", exitCode: 0 });
        for (const name of ["greet", "ping-host", "say-hello"]) {
          expect(added.stdout).toContain(`"laranja/${name}"`);
        }
        expect(suco("add", "aicd/abilities").exitCode).toBe(0);

        const run = (name: string) => suco("run", name, ...INPUT);
        // It uses the ability of its own owner.
        for (const name of ["laranja/say-hello", "laranja/greet"]) {
          expect(run(name)).toMatchObject({
            stdout: expect.stringContaining('"Oi you"'),
            stderr: "",
          });
        }
        expect(run("aicd/say-hello").stdout).toContain('"Hello you"');
        expect(run("laranja/ping-host").stdout).toContain('"Fake you"');
        expect(run("ping-host").stderr).toContain("InvalidAbilityInput");
        expect(run("say-hello").stderr).toContain("AbilityNotFound");

        // An ability of the user can use both, and has a name without an owner.
        const from = (owner: string) =>
          `import { SayHello as ${owner} } from "../${owner}/say-hello/contract.ts";`;
        const imports = `${from("laranja")}\n${from("aicd")}`;
        yield* write(`${home}/.agents/abilities`, {
          "say-hello/contract.ts": contract(
            "SayHello",
            "say-hello",
            "uses: [laranja, aicd],",
            imports,
          ),
          "say-hello/live.ts": live(
            "SayHello",
            `Effect.all([laranja, aicd]).pipe(Effect.map(([one, two]) => (input) =>
              Effect.all([one(input), two(input)]).pipe(
                Effect.map((all) => ({ result: all.map(({ result }) => result).join(", ") })),
              )))`,
            imports,
          ),
        });
        expect(run("say-hello")).toMatchObject({
          stdout: expect.stringContaining('"Oi you, Hello you"'),
          stderr: "",
        });
        const { stdout } = suco("show", "say-hello");
        expect(stdout).toContain('"ability": "laranja/say-hello"');
        expect(stdout).toContain('"ability": "aicd/say-hello"');

        // The same command updates it.
        yield* commit(theirs, { "say-hello/live.ts": saying("Olá") });
        expect(suco("add", "laranja/tools", "say-hello").exitCode).toBe(1);
        expect(suco("add", "Laranja/tools", "say-hello").exitCode).toBe(0);
        expect(run("laranja/greet").stdout).toContain('"Olá you"');

        // It is no problem if the folder of an owner stays without abilities.
        rmSync(`${home}/.agents/abilities/aicd/say-hello`, { recursive: true });
        rmSync(`${home}/.agents/abilities/say-hello`, { recursive: true });
        expect(run("laranja/greet").stderr).toBe("");
      }),
    ),
  60_000,
);

test(
  "suco add does not write in a folder of the user with the name of the owner",
  () =>
    withAbilities({}, (suco, home) =>
      Effect.gen(function* () {
        yield* write(home, {
          ".gitconfig": `[url "${home}/hub/"]\n  insteadOf = https://github.com/\n`,
        });
        yield* commit(`${home}/hub/laranja/tools.git`, sayHello);
        const abilities = `${home}/.agents/abilities`;
        const refused = () => {
          expect(suco("add", "laranja/tools")).toMatchObject({
            stderr: expect.stringContaining("You have your own folder"),
            exitCode: 1,
          });
        };

        yield* write(abilities, { "laranja/live.ts": "" });
        refused();
        expect(existsSync(`${abilities}/laranja/say-hello`)).toBe(false);

        // Many people link to a folder where they work.
        rmSync(`${abilities}/laranja`, { recursive: true });
        mkdirSync(`${home}/work`);
        symlinkSync(`${home}/work`, `${abilities}/laranja`);
        refused();
        expect(existsSync(`${home}/work/say-hello`)).toBe(false);

        yield* write(`${home}/work`, sayHello);
        expect(suco("run", "laranja/say-hello", ...INPUT)).toMatchObject({
          stdout: expect.stringContaining('"Hello you"'),
          stderr: "",
        });
      }),
    ),
  60_000,
);

test("the namespace is the owner in the address of the repository", () =>
  Effect.gen(function* () {
    const owners = {
      "Laranja/tools": "laranja",
      "37signals/tools#v1": "37signals",
      "https://github.com/AICD/tools.git": "aicd",
      "https://gitlab.com/my-team/backend/tools": "my-team",
      "https://git.sr.ht/~jack/tools": "jack",
      "git@github.com:Laranja/tools.git": "laranja",
      "ssh://git@github.com:22/laranja/tools": "laranja",
      // Nobody is in these, so the names stay short.
      "./laranja/tools": undefined,
      "/home/laranja/tools": undefined,
      "file:///home/laranja/tools": undefined,
      "C:/Users/laranja/tools": undefined,
      "C:\\Users\\laranja\\tools": undefined,
      "https://localhost/tools.git": undefined,
      "git@localhost:tools.git": undefined,
      "git@localhost:/srv/tools.git": undefined,
    };
    for (const [source, owner] of Object.entries(owners)) {
      const { namespace } = yield* parseSource(source);
      expect({ source, namespace }).toEqual({ source, namespace: owner });
    }
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise));

test("no owner gets a namespace that looks like the one of another owner", () =>
  Effect.gen(function* () {
    const owners = [
      "my_team",
      "_laranja",
      "laranja_",
      "laranja.",
      "laranja-",
      "-laranja",
      "la--ranja",
      "la.ranja",
      "~~laranja",
      "%6caranja",
      "laranj\u00e1",
      // Lower case makes this a normal `k`.
      "\u212aiwi",
      "a".repeat(65),
    ];
    for (const owner of owners) {
      for (const address of ["https://gitlab.com/", "git@gitlab.com:"]) {
        const { message } = yield* parseSource(`${address}${owner}/tools`).pipe(
          Effect.flip,
        );
        expect(message).toContain("cannot be a namespace");
      }
    }
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise));

/** Each call makes another ability with the same name. */
const counterOf = (owner: string): unknown => {
  const total = { total: Schema.Int };
  class Count extends Ability("count", {
    description: "Count its own calls.",
    effect: "reads",
    input: {},
    output: total,
    errors: [StateUnavailable],
    state: { fields: total, initial: { total: 0 } },
  }) {}
  return Count.live(
    Effect.succeed((_, { modify }) =>
      modify(({ total: before }) => {
        const after = { total: before + 1 };
        return [after, after];
      }),
    ),
  ).withName(`${owner}/count`);
};

test("an ability can get another name more than once", () => {
  const counter = counterOf("laranja");
  const names = isImplementation(counter)
    ? [
        counter,
        counter.withName("aicd/count"),
        counter.withName("b").withName("c"),
      ]
    : [];
  expect(names.map(({ contract }) => contract.name)).toEqual([
    "laranja/count",
    "aicd/count",
    "c",
  ]);
});

test("two owners do not share state or history, and MCP has a tool for each", () =>
  Effect.gen(function* () {
    const client = yield* McpTest.makeClient(mcpTools, {
      protocols: [McpProtocol.v2025_11_25],
    });
    const call = (name: string, input = {}) =>
      client
        .callTool({ name, arguments: input })
        .pipe(Effect.map(({ structuredContent }) => structuredContent));
    const { tools } = yield* client.listTools();
    expect(tools.map(({ name }) => name).toSorted()).toEqual([
      "aicd_count",
      "inspect-runs",
      "laranja_count",
    ]);

    expect(yield* call("laranja_count")).toEqual({ total: 1 });
    expect(yield* call("laranja_count")).toEqual({ total: 2 });
    expect(yield* call("aicd_count")).toEqual({ total: 1 });

    // An agent knows the name of the tool, and a person the other name.
    for (const [ability, runs] of [
      ["laranja_count", 2],
      ["laranja/count", 2],
      ["aicd_count", 1],
      ["count", 0],
    ] as const) {
      const steps = [{ ability: ability.replace("_", "/") }];
      expect(yield* call("inspect-runs", { ability })).toMatchObject({
        runs: Array.from({ length: runs }, () => ({ steps })),
      });
    }

    const catalogue = yield* Catalogue;
    const { state } = yield* catalogue.get("laranja/count");
    const { stored } = yield* Effect.fromOption(state);
    expect(yield* stored).toMatchObject({ value: { total: 2 } });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Catalogue.layer(
        [InspectRunsLive],
        ["laranja", "aicd"].map(counterOf).filter(isImplementation),
      ).pipe(
        Layer.provide(RunLog.layer),
        Layer.provide(memoryRunsLayer(1_000_000)),
        Layer.provide(SecureRandom.layerWebCrypto),
        Layer.provide(memoryStatesLayer),
      ),
    ),
    Effect.runPromise,
  ));

test("partial checkout picks the first collection with an ability and includes its private code", () => {
  const tree = new Set([
    "docs/video.mp4",
    "abilities/read/contract.ts",
    "_other/file.ts",
  ]);
  expect(collectionPaths(tree).folders.size).toBe(0);
  tree.add("hello/contract.ts");
  tree.add("hello/live.ts");
  expect(collectionPaths(tree).folders).toEqual(new Set(["hello", "_other"]));
  tree.add(".agents/abilities/hello/contract.ts");
  tree.add(".agents/abilities/hello/live.ts");
  expect(collectionPaths(tree).folders).toEqual(
    new Set([".agents/abilities/hello"]),
  );
  tree.add("abilities/read/live.ts");
  tree.add("abilities/_text/more/en.ts");
  expect(collectionPaths(tree).folders).toEqual(
    new Set(["abilities/read", "abilities/_text"]),
  );
});
