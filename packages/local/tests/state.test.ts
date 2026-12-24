import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Option, Schema } from "effect";
import { Ability, StateUnavailable } from "suco";
import { RunLog } from "suco/runs";
import { AbilityStates } from "suco/state";
import { localStatesLayer } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const total = { total: Schema.Int };
const counter = {
  description: "Count its own calls.",
  effect: "reads",
  input: {},
  output: total,
  errors: [StateUnavailable],
} as const;
const state = { fields: total, initial: { total: 0 } };

class CountHere extends Ability("count-here", { ...counter, state }) {}
class CountAll extends Ability("count-all", {
  ...counter,
  state: { ...state, scope: "user" },
}) {}

const add = ({ total: before }: { readonly total: number }) => {
  const after = { total: before + 1 };
  return [after, after] as const;
};
const CountHereLive = CountHere.live(
  Effect.succeed((_, { modify }) => modify(add)),
);
const CountAllLive = CountAll.live(
  Effect.succeed((_, { modify }) => modify(add)),
);

const inDirectory = <A, E>(
  use: (directory: string) => Effect.Effect<A, E, FileSystem.FileSystem>,
) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.makeTempDirectoryScoped()),
    Effect.flatMap(use),
    Effect.scoped,
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  );

const countersIn = (directory: string, from: string) =>
  Layer.mergeAll(CountHereLive.layer, CountAllLive.layer).pipe(
    Layer.provideMerge(localStatesLayer(Effect.succeed(directory), from)),
    Layer.provide(RunLog.layerNoop),
    Layer.provide(BunServices.layer),
  );

const countHere = Effect.gen(function* () {
  return (yield* (yield* CountHere)({})).total;
});
const countAll = Effect.gen(function* () {
  return (yield* (yield* CountAll)({})).total;
});
const rememberedHere = CountHereLive.bound.pipe(
  Effect.flatMap(({ state: remembered }) => Effect.fromOption(remembered)),
);

const git = (...args: ReadonlyArray<string>) => {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  const { exitCode, stderr } = Bun.spawnSync(["git", ...identity, ...args], {
    env: { PATH: process.env["PATH"], GIT_CONFIG_GLOBAL: "/dev/null" },
    stderr: "pipe",
  });
  expect(String(stderr), String(exitCode)).not.toContain("fatal");
};

test("worktrees of a repository share state, and other projects do not", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const at = (name: string) => `${directory}/${name}`;
      git("init", "-q", at("repo"));
      git("-C", at("repo"), "commit", "-q", "--allow-empty", "-m", "first");
      git("-C", at("repo"), "worktree", "add", "-q", at("worktree"));
      git("clone", "-q", "--bare", at("repo"), at("bare/.bare"));
      yield* fs.writeFileString(at("bare/.git"), "gitdir: ./.bare\n");
      git("-C", at("bare"), "worktree", "add", "-q", at("bare/one"), "-b", "x");
      yield* fs.makeDirectory(at("repo/src"));
      yield* fs.makeDirectory(at("plain/src"), { recursive: true });

      const run = (from: string) =>
        Effect.all([countHere, countAll]).pipe(
          Effect.provide(countersIn(at("data"), at(from))),
        );
      expect(yield* run("repo")).toEqual([1, 1]);
      expect(yield* run("repo/src")).toEqual([2, 2]);
      expect(yield* run("worktree")).toEqual([3, 3]);
      expect(yield* run("bare")).toEqual([1, 4]);
      expect(yield* run("bare/one")).toEqual([2, 5]);
      expect(yield* run("plain")).toEqual([1, 6]);
      expect(yield* run("plain/src")).toEqual([1, 7]);

      git("init", "-q", at("linked"));
      yield* fs.rename(at("linked/.git"), at("real.git"));
      yield* fs.symlink(at("real.git"), at("linked/.git"));
      git("-C", at("linked"), "commit", "-q", "--allow-empty", "-m", "first");
      git("-C", at("linked"), "worktree", "add", "-q", at("linked-worktree"));
      expect(yield* run("linked")).toEqual([1, 8]);
      expect(yield* run("linked-worktree")).toEqual([2, 9]);
    }),
  ));

test.each([
  ["cannot be read", "UPDATE entries SET value = '{not JSON'"],
  [
    "cannot be written",
    "CREATE TRIGGER full BEFORE UPDATE ON entries BEGIN SELECT RAISE(ABORT, 'full'); END",
  ],
])("a stored value that %s is an error of the ability", (_, damage) =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      yield* countHere;
      const db = new Database(`${directory}/state.sqlite`);
      db.run(damage);
      db.close();
      expect(yield* Effect.flip(countHere)).toMatchObject({
        _tag: "StateUnavailable",
        ability: "count-here",
      });
    }).pipe(Effect.provide(countersIn(directory, directory))),
  ),
);

test("schema mismatch, missing store, and stateless contract rules fail safely", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const states = yield* AbilityStates;
        const old = { total: "three" };
        yield* states
          .slot("count-here", "project")
          .modify(() => Effect.succeed([undefined, Option.some(old)]));
        expect(yield* Effect.flip(countHere)).toMatchObject({
          _tag: "StateUnavailable",
          reason: expect.stringContaining("suco state count-here --clear"),
        });
        const { stored, clear } = yield* rememberedHere;
        expect(yield* stored).toEqual(Option.some(old));
        yield* clear;
        expect(yield* countHere).toBe(1);
      }).pipe(Effect.provide(countersIn(directory, directory)));

      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(`${directory}/file`, "");
      expect(
        (yield* Effect.flip(countHere).pipe(
          Effect.provide(countersIn(`${directory}/file`, directory)),
        ))._tag,
      ).toBe("StateUnavailable");

      const nowhere = CountHereLive.layer.pipe(
        Layer.provide(
          localStatesLayer(StateUnavailable.make({ ability: "", reason: "" })),
        ),
        Layer.provide([RunLog.layerNoop, BunServices.layer]),
      );
      expect(
        yield* Effect.flip(countHere).pipe(Effect.provide(nowhere)),
      ).toMatchObject({ ability: "count-here" });

      const alone = CountHereLive.layer.pipe(Layer.provide(RunLog.layerNoop));
      expect(
        yield* Effect.flip(countHere).pipe(Effect.provide(alone)),
      ).toMatchObject({ reason: "No layer provides AbilityStates" });

      class Stateless extends Ability("stateless", counter) {}
      const withState = Effect.succeed((_: object, _state: unknown) =>
        Effect.succeed({ total: 0 }),
      );
      // @ts-expect-error -- its contract declares no state
      expect(Stateless.live(withState).contract.name).toBe("stateless");
      expect(CountHere.contract.effect).toBe("writes");
    }),
  ));

test(
  "suco state reports legacy kept results, corrupt results, and AbilityHasNoState",
  () =>
    inDirectory((directory) =>
      Effect.gen(function* () {
        const suco = (...args: ReadonlyArray<string>) => {
          const { exitCode, stdout, stderr } = Bun.spawnSync(
            ["bun", "packages/cli/src/main.ts", "state", ...args],
            {
              cwd: ROOT,
              env: { PATH: process.env["PATH"], SUCO_DATA: directory },
              stdout: "pipe",
              stderr: "pipe",
            },
          );
          return {
            exitCode,
            stdout: String(stdout).replace(/\s/gu, ""),
            stderr: String(stderr),
          };
        };
        const result = { at: "2026", input: {}, output: 1 };
        yield* AbilityStates.pipe(
          Effect.flatMap((states) =>
            Effect.forEach(
              [
                ["write-file.results", [result]],
                ["ping-host.results", "not a list"],
              ] as const,
              ([slot, stored]) =>
                states
                  .slot(slot, "project")
                  .modify(() =>
                    Effect.succeed([undefined, Option.some(stored)]),
                  ),
            ),
          ),
          Effect.provide(countersIn(directory, ROOT)),
        );
        expect(suco("write-file").stdout).toBe(
          '{"results":[{"at":"2026","input":{},"output":1}]}',
        );
        expect(suco("write-file", "--clear")).toMatchObject({
          exitCode: 0,
          stdout: "{}",
        });
        expect(suco("write-file").exitCode).toBe(1);
        expect(suco("ping-host").stderr).toContain("StateUnavailable");
        expect(suco("ping-host", "--clear").exitCode).toBe(0);
        expect(suco("ping-host")).toMatchObject({
          exitCode: 1,
          stdout: "",
          stderr: expect.stringContaining("AbilityHasNoState"),
        });
      }),
    ),
  30_000,
);
