import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Option, Schema } from "effect";
import { Ability, StateUnavailable } from "suco";
import { RunLog } from "suco/runs";
import { AbilityStates, memoryStatesLayer } from "suco/state";
import { localStatesLayer } from "../src/index.ts";
import { countInProcess } from "./fixtures/state.ts";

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

/** Both counters, as a process that starts in the folder `from` has them. */
const countersIn = (directory: string, from: string) =>
  Layer.mergeAll(CountHereLive.layer, CountAllLive.layer).pipe(
    Layer.provideMerge(localStatesLayer(Effect.succeed(directory), from)),
    Layer.provide(RunLog.layerNoop),
    Layer.provide(BunServices.layer),
  );

const countHere = Effect.gen(function* () {
  const count = yield* CountHere;
  return (yield* count({})).total;
});
const countAll = Effect.gen(function* () {
  const count = yield* CountAll;
  return (yield* count({})).total;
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

      // `.git` can be a link, and a worktree has the path that it points to.
      git("init", "-q", at("linked"));
      yield* fs.rename(at("linked/.git"), at("real.git"));
      yield* fs.symlink(at("real.git"), at("linked/.git"));
      git("-C", at("linked"), "commit", "-q", "--allow-empty", "-m", "first");
      git("-C", at("linked"), "worktree", "add", "-q", at("linked-worktree"));
      expect(yield* run("linked")).toEqual([1, 8]);
      expect(yield* run("linked-worktree")).toEqual([2, 9]);
    }),
  ));

test("calls at the same time do not lose a change", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const states = yield* AbilityStates;
      const { read, modify } = states.slot("slow", "project");
      yield* Effect.replicateEffect(
        modify((stored) =>
          Effect.sleep("5 millis").pipe(
            Effect.as([
              undefined,
              Option.some(Number(Option.getOrElse(stored, () => 0)) + 1),
            ] as const),
          ),
        ),
        8,
        { concurrency: "unbounded" },
      );
      expect(yield* read).toEqual(Option.some(8));
    }).pipe(Effect.provide(countersIn(directory, directory))),
  ));

test(
  "processes at the same time do not lose a change",
  () =>
    inDirectory((directory) =>
      Effect.gen(function* () {
        const processes = Array.from({ length: 4 }, () =>
          countInProcess(directory, 50),
        );
        for (const { exited, stderr } of processes) {
          const text = new Response(stderr).text();
          expect(yield* Effect.promise(() => text)).toBe("");
          expect(yield* Effect.promise(() => exited)).toBe(0);
        }
        const states = yield* AbilityStates;
        expect(yield* states.slot("counter", "user").read).toEqual(
          Option.some(200),
        );
      }).pipe(Effect.provide(countersIn(directory, directory))),
    ),
  30_000,
);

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

test("state that does not match the contract is kept until it is cleared", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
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
      expect(yield* stored).toEqual(Option.none());
      expect(yield* countHere).toBe(1);
    }).pipe(Effect.provide(countersIn(directory, directory))),
  ));

test("an ability fails if its state has no place, and does not start again", () =>
  inDirectory((directory) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(`${directory}/file`, "");
      const failed = yield* Effect.flip(countHere).pipe(
        Effect.provide(countersIn(`${directory}/file`, directory)),
      );
      expect(failed._tag).toBe("StateUnavailable");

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
    }),
  ));

test("state in memory lasts as long as the process", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* countHere).toBe(1);
      expect(yield* countHere).toBe(2);
      const { stored, clear } = yield* rememberedHere;
      expect(yield* stored).toEqual(Option.some({ total: 2 }));
      yield* clear;
      expect(yield* countHere).toBe(1);
    }).pipe(
      Effect.provide(
        CountHereLive.layer.pipe(
          Layer.provideMerge(memoryStatesLayer),
          Layer.provide(RunLog.layerNoop),
        ),
      ),
    ),
  ));

test("an ability without state in its contract gets none", () => {
  class Stateless extends Ability("stateless", counter) {}
  const withState = Effect.succeed((_: object, _state: unknown) =>
    Effect.succeed({ total: 0 }),
  );
  // @ts-expect-error -- its contract declares no state
  const wrong = Stateless.live(withState);
  const right = Stateless.live(
    Effect.succeed(() => Effect.succeed({ total: 0 })),
  );
  expect(wrong.contract).toEqual(right.contract);
});

test("an ability that remembers is at least one that writes", () => {
  expect(CountHere.contract.effect).toBe("writes");
});

test(
  "the suco command shows and clears the state of this project",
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
        const reachable = { localhost: true };
        const result = { at: "2026", input: {}, output: 1 };
        yield* AbilityStates.pipe(
          Effect.flatMap((states) =>
            Effect.forEach(
              [
                ["watch-hosts", { reachable }],
                ["watch-hosts.results", [result]],
                // An earlier version of it kept this.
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

        const kept = (value: string, results = "") => ({
          exitCode: 0,
          stdout: `{"scope":"project","state":${value},"results":[${results}]}`,
          stderr: "",
        });
        const one = '{"at":"2026","input":{},"output":1}';
        const before = kept('{"reachable":{"localhost":true}}', one);
        expect(suco("write-file").stdout).toBe(`{"results":[${one}]}`);
        expect(suco("write-file", "--clear")).toMatchObject({
          exitCode: 0,
          stdout: "{}",
        });
        expect(suco("write-file").exitCode).toBe(1);
        expect(suco("ping-host").stderr).toContain("StateUnavailable");
        expect(suco("ping-host", "--clear").exitCode).toBe(0);
        expect(suco("watch-hosts")).toEqual(before);
        expect(suco("watch-hosts", "--clear")).toEqual(kept("null"));
        expect(suco("watch-hosts")).toEqual(kept("null"));
        expect(suco("ping-host")).toMatchObject({
          exitCode: 1,
          stdout: "",
          stderr: expect.stringContaining("AbilityHasNoState"),
        });
      }),
    ),
  30_000,
);
