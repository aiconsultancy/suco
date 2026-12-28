import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Option, Ref, Schema } from "effect";
import { Ability, StateUnavailable } from "suco";
import { RunLog } from "suco/runs";
import { AbilityStates } from "suco/state";
import { localStatesLayer } from "../src/index.ts";
import { nameOfAddress } from "../src/internal/project.ts";
import { countInProcess } from "./fixtures/states.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const total = { total: Schema.Int };
const base = {
  description: "Count calls.",
  effect: "reads",
  input: {},
  output: total,
  errors: [StateUnavailable],
} as const;
const state = { fields: total, initial: { total: 0 } };

class CountHere extends Ability("count-here", { ...base, state }) {}
class CountAll extends Ability("count-all", {
  ...base,
  state: { ...state, scope: "user" },
}) {}
const bump = ({ total: n }: { readonly total: number }) => {
  const next = { total: n + 1 };
  return [next, next] as const;
};
const CountHereImplementation = CountHere.implement(
  Effect.succeed((_, { modify }) => modify(bump)),
);
const CountAllImplementation = CountAll.implement(
  Effect.succeed((_, { modify }) => modify(bump)),
);

const inDir = <A, E>(
  use: (dir: string) => Effect.Effect<A, E, FileSystem.FileSystem>,
) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.makeTempDirectoryScoped()),
    Effect.flatMap(use),
    Effect.scoped,
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  );

const countersIn = (dir: string, from: string) =>
  Layer.mergeAll(
    CountHereImplementation.layer,
    CountAllImplementation.layer,
  ).pipe(
    Layer.provideMerge(localStatesLayer(Effect.succeed(dir), from)),
    Layer.provide(RunLog.layerNoop),
    Layer.provide(BunServices.layer),
  );
const countHere = CountHere.pipe(
  Effect.flatMap((fn) => fn({})),
  Effect.map((r) => r.total),
);
const countAll = CountAll.pipe(
  Effect.flatMap((fn) => fn({})),
  Effect.map((r) => r.total),
);

const git = (...args: ReadonlyArray<string>) => {
  const { exitCode, stderr } = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    {
      env: { PATH: process.env["PATH"], GIT_CONFIG_GLOBAL: "/dev/null" },
      stderr: "pipe",
    },
  );
  expect(String(stderr), String(exitCode)).not.toContain("fatal");
};

test("worktrees, bare repos, and symlinked .git share project state while user scope spans all", () =>
  inDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const at = (name: string) => `${dir}/${name}`;
      git("init", "-q", at("repo"));
      git("-C", at("repo"), "commit", "-q", "--allow-empty", "-m", "first");
      git("-C", at("repo"), "worktree", "add", "-q", at("worktree"));
      git("clone", "-q", "--bare", at("repo"), at("bare/.bare"));
      yield* fs.writeFileString(at("bare/.git"), "gitdir: ./.bare\n");
      git("-C", at("bare"), "worktree", "add", "-q", at("bare/one"), "-b", "x");
      yield* fs.makeDirectory(at("repo/src"));
      yield* fs.makeDirectory(at("plain/src"), { recursive: true });

      git("init", "-q", at("linked"));
      yield* fs.rename(at("linked/.git"), at("real.git"));
      yield* fs.symlink(at("real.git"), at("linked/.git"));
      git("-C", at("linked"), "commit", "-q", "--allow-empty", "-m", "first");
      git("-C", at("linked"), "worktree", "add", "-q", at("linked-worktree"));

      const run = (from: string) =>
        Effect.all([countHere, countAll]).pipe(
          Effect.provide(countersIn(at("data"), at(from))),
        );
      for (const [from, expected] of [
        ["repo", [1, 1]],
        ["repo/src", [2, 2]],
        ["worktree", [3, 3]],
        ["bare", [1, 4]],
        ["bare/one", [2, 5]],
        ["plain", [1, 6]],
        ["plain/src", [1, 7]],
        ["linked", [1, 8]],
        ["linked-worktree", [2, 9]],
      ] as const) {
        expect(yield* run(from)).toEqual([...expected]);
      }
    }),
  ));

/** A process that counts. It ends with the scope, also if it still waits. */
const counting = (...args: Parameters<typeof countInProcess>) =>
  Effect.acquireRelease(
    Effect.sync(() => countInProcess(...args)),
    (child) => Effect.sync(() => child.kill()),
  ).pipe(
    Effect.map((child) => {
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const read = Effect.promise(() => reader.read()).pipe(
        Effect.map(({ done, value }) => {
          text += decoder.decode(value);
          return done;
        }),
      );
      return {
        /** Its first change has read the state. */
        started: read,
        /** All lines that it prints until it ends. */
        ended: read.pipe(
          Effect.repeat({ until: (done) => done }),
          Effect.map(() => text.trim().split("\n")),
        ),
      };
    }),
  );
const totalOf = (dir: string, ability: string) =>
  AbilityStates.pipe(
    Effect.flatMap(({ slot }) => slot(ability, "project").read),
    Effect.provide(countersIn(dir, dir)),
  );

test("a slow change of one ability stops no other one", () =>
  inDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const go = `${dir}/go`;
      const slow = yield* counting(dir, "slow", 1, go);
      yield* slow.started;
      const others = yield* Effect.forEach(
        ["other", "slow.results"],
        (ability) =>
          counting(dir, ability, 3).pipe(Effect.flatMap(({ ended }) => ended)),
        { concurrency: "unbounded" },
      );
      expect(others.map((lines) => lines.at(-1))).toEqual(["done", "done"]);
      expect(yield* totalOf(dir, "other")).toEqual(Option.some(3));
      expect(yield* totalOf(dir, "slow")).toEqual(Option.none());

      // This one is faster with the same state, so the slow one runs its change again.
      const fast = yield* counting(dir, "slow", 1);
      expect(yield* fast.ended).toEqual(["change", "done"]);
      yield* fs.writeFileString(go, "");
      expect(yield* slow.ended).toEqual(["change", "change", "done"]);
      expect(yield* totalOf(dir, "slow")).toEqual(Option.some(2));
    }).pipe(Effect.scoped),
  ));

test("all tries of a change use the project and the folder of the first one", () =>
  inDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const shop = `${dir}/shop`;
      yield* fs.makeDirectory(shop);
      const folders = yield* Ref.make(0);
      const folder = Ref.updateAndGet(folders, (n) => n + 1).pipe(
        Effect.map((n) => `${dir}/data${n > 2 ? "-moved" : ""}`),
      );
      const { slot } = yield* AbilityStates.pipe(
        Effect.provide(
          localStatesLayer(folder, shop).pipe(Layer.provide(BunServices.layer)),
        ),
      );
      const { modify } = slot("a", "project");
      const set = (value: string) =>
        modify(() => Effect.succeed([undefined, Option.some(value)] as const));
      yield* set("first");

      const seen = yield* Ref.make<ReadonlyArray<unknown>>([]);
      yield* modify(
        Effect.fnUntraced(function* (stored) {
          const all = yield* Ref.updateAndGet(seen, (before) => [
            ...before,
            Option.getOrNull(stored),
          ]);
          if (all.length === 1) {
            const db = new Database(`${dir}/data/state.sqlite`);
            db.run("UPDATE entries SET value = '\"other\"'");
            db.close();
            // This is what `git init` does. The folder is another project now.
            yield* Effect.orDie(fs.makeDirectory(`${shop}/.git`));
          }
          return [undefined, Option.none()] as const;
        }),
      );
      // It does not remove what it has not read.
      expect(yield* Ref.get(seen)).toEqual(["first", "other"]);
      expect(yield* Ref.get(folders)).toBe(2);
      const db = new Database(`${dir}/data/state.sqlite`);
      expect(db.query("SELECT * FROM entries").all()).toEqual([]);
      db.close();
    }),
  ));

test("many processes change the same state at once, and no change is lost", () =>
  inDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const go = `${dir}/go`;
      const [processes, times] = [6, 10];
      const all = yield* Effect.forEach(
        Array.from({ length: processes }, () => "shared"),
        (ability) => counting(dir, ability, times, go),
      );
      // All of them have read the same state, and only one can be the first.
      yield* Effect.forEach(all, ({ started }) => started);
      yield* fs.writeFileString(go, "");
      const lines = (yield* Effect.forEach(all, ({ ended }) => ended)).flat();
      const count = (line: string) =>
        lines.filter((one) => one === line).length;
      expect(count("done")).toBe(processes);
      expect(count("change")).toBeGreaterThanOrEqual(
        processes * times + processes - 1,
      );
      expect(yield* totalOf(dir, "shared")).toEqual(
        Option.some(processes * times),
      );
    }).pipe(Effect.scoped),
  ));

test.each([
  ["corrupt JSON", "UPDATE entries SET value = '{not JSON'"],
  [
    "unwritable table",
    "CREATE TRIGGER full BEFORE UPDATE ON entries BEGIN SELECT RAISE(ABORT, 'full'); END",
  ],
])("damaged state (%s) fails with StateUnavailable", (_, damage) =>
  inDir((dir) =>
    Effect.gen(function* () {
      yield* countHere;
      const db = new Database(`${dir}/state.sqlite`);
      db.run(damage);
      db.close();
      expect(yield* Effect.flip(countHere)).toMatchObject({
        _tag: "StateUnavailable",
        ability: "count-here",
      });
    }).pipe(Effect.provide(countersIn(dir, dir))),
  ),
);

test(
  "schema mismatch, unwritable store, and CLI legacy/corrupt results fail safely",
  () =>
    inDir((dir) =>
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
          const { stored, clear } = yield* CountHereImplementation.bound.pipe(
            Effect.flatMap((b) => Effect.fromOption(b.state)),
          );
          expect(yield* stored).toEqual(Option.some(old));
          yield* clear;
          expect(yield* countHere).toBe(1);
        }).pipe(Effect.provide(countersIn(dir, dir)));

        yield* (yield* FileSystem.FileSystem).writeFileString(
          `${dir}/file`,
          "",
        );
        expect(
          (yield* Effect.flip(countHere).pipe(
            Effect.provide(countersIn(`${dir}/file`, dir)),
          ))._tag,
        ).toBe("StateUnavailable");

        // CLI handles legacy kept results on stateless ability, corrupt results, and AbilityHasNoState.
        const suco = (...args: ReadonlyArray<string>) => {
          const { exitCode, stdout, stderr } = Bun.spawnSync(
            ["bun", "packages/cli/src/main.ts", "state", ...args],
            {
              cwd: ROOT,
              env: { PATH: process.env["PATH"], SUCO_DATA: dir },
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
          Effect.provide(countersIn(dir, ROOT)),
        );
        expect(suco("write-file").stdout).toBe(
          `{"source":"SUCO_DATA","destination":"${dir}","results":[{"at":"2026","input":{},"output":1}]}`,
        );
        expect(suco("write-file", "--clear")).toMatchObject({
          exitCode: 0,
          stdout: `{"source":"SUCO_DATA","destination":"${dir}"}`,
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

test("the same Git origin has one bucket name without credentials", () => {
  for (const remote of [
    "git@github.com:Owner/Shop.git",
    "ssh://git@github.com/owner/shop.git/",
    "https://user:password@GitHub.com/owner/shop",
  ]) {
    expect(nameOfAddress(remote)).toBe("github.com/owner/shop");
  }
  for (const remote of ["../shop", "file:///tmp/shop", "alias:owner/shop"]) {
    expect(nameOfAddress(remote)).toBeUndefined();
  }
});

test("Git origin keeps nondefault ports distinct", () => {
  for (const port of [2222, 2223]) {
    expect(
      nameOfAddress(`ssh://git@host.example:${String(port)}/owner/shop.git`),
    ).toBe(`host.example@${String(port)}/owner/shop`);
  }
  expect(nameOfAddress("ssh://git@host.example:22/owner/shop.git")).toBe(
    "host.example/owner/shop",
  );
});
