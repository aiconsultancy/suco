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
