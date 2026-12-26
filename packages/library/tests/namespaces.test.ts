import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpTest } from "effect/ai";
import { Digest, SecureRandom } from "effect/crypto";
import { Ability, isImplementation, StateUnavailable } from "suco";
import { Catalogue } from "suco/catalogue";
import { InspectRunsImplementation } from "suco/history";
import { memoryHistoryLayer } from "suco/local";
import { memoryStatesLayer } from "suco/state";
import { mcpTools } from "../../cli/src/mcp.ts";
import { collectionPaths, parseSource } from "../src/internal/git.ts";
import { PLACES } from "../src/internal/offer.ts";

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
const counterOf = (owner: string) => {
  const total = { total: Schema.Int };
  class Count extends Ability("count", {
    description: "Count its own calls.",
    effect: "reads",
    input: {},
    output: total,
    errors: [StateUnavailable],
    state: { fields: total, initial: { total: 0 } },
  }) {}
  return Count.implement(
    Effect.succeed((_, { modify }) =>
      modify(({ total: before }) => {
        const after = { total: before + 1 };
        return [after, after];
      }),
    ),
  ).withName(`${owner}/count`);
};

test("withName renames abilities and namespaces isolate MCP tools, state, and history", () =>
  Effect.gen(function* () {
    const counter = counterOf("laranja");
    const renamed = counter.withName("aicd/count");
    expect(counter.contract.name).toBe("laranja/count");
    expect(renamed.contract.name).toBe("aicd/count");
    expect(renamed.withName("another").contract.name).toBe("another");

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
      "code",
      "inspect-runs",
      "laranja_count",
    ]);
    expect(yield* call("laranja_count")).toEqual({ total: 1 });
    expect(yield* call("laranja_count")).toEqual({ total: 2 });
    expect(yield* call("aicd_count")).toEqual({ total: 1 });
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
    const { state } = yield* (yield* Catalogue).get("laranja/count");
    expect(yield* (yield* Effect.fromOption(state)).stored).toMatchObject({
      value: { total: 2 },
    });
    expect(
      yield* call("code", {
        program: 'return await tools["laranja/count"]({})',
      }),
    ).toEqual({ value: { total: 3 } });
    expect(
      (yield* client.callTool({
        name: "code",
        arguments: { program: 'return await tools["laranja_count"]({})' },
      })).isError,
    ).toBe(true);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Catalogue.layer(
        [InspectRunsImplementation],
        ["laranja", "aicd"]
          .map((owner): unknown => counterOf(owner))
          .filter(isImplementation),
      ).pipe(
        Layer.provideMerge(memoryHistoryLayer(1_000_000)),
        Layer.provide(SecureRandom.layerWebCrypto),
        Layer.provide(memoryStatesLayer),
        Layer.provideMerge(BunServices.layer),
        Layer.provideMerge(Digest.layerWebCrypto),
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
  expect(collectionPaths(tree, PLACES).folders.size).toBe(0);
  tree.add("hello/contract.ts");
  // The name from before Suco 0.7.0 counts too.
  tree.add("hello/live.ts");
  expect(collectionPaths(tree, PLACES).folders).toEqual(
    new Set(["hello", "_other"]),
  );
  tree.add(".agents/abilities/hello/contract.ts");
  tree.add(".agents/abilities/hello/run.ts");
  expect(collectionPaths(tree, PLACES).folders).toEqual(
    new Set([".agents/abilities/hello"]),
  );
  tree.add("abilities/read/run.ts");
  tree.add("abilities/_text/more/en.ts");
  expect(collectionPaths(tree, PLACES).folders).toEqual(
    new Set(["abilities/read", "abilities/_text"]),
  );
});
