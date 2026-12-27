import { Effect, Path } from "effect";
import { makeGit } from "../_git/index.ts";
import { FindMergedBranches, MainBranchNotFound } from "./contract.ts";

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
const refOf = (name: string) => `refs/heads/${name}`;
/**
 * Settings that replace each merge program with one that fails, so that Git runs none. They come through
 * the environment and not with `-c`, because the name of a program can have a `=`.
 */
const driverEnv = (stdout: string): Record<string, string> => {
  const names = stdout.split("\0").filter(Boolean);
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ["merge.default", "text"],
    ["merge.union.driver", "false"],
    ...names.map((name) => [name, "false"] as const),
  ];
  const env: Record<string, string> = {
    GIT_CONFIG_COUNT: String(pairs.length),
  };
  pairs.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
};

export const FindMergedBranchesImplementation = FindMergedBranches.implement(
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    const gitIn = yield* makeGit;

    return Effect.fn(function* ({ folder = ".", main, timeoutSeconds }) {
      const repository = paths.resolve(folder);
      const git = gitIn(repository, timeoutSeconds);
      const list = (...filter: ReadonlyArray<string>) =>
        git([
          "for-each-ref",
          "--format=%(refname:lstrip=2)%00%(worktreepath)%00%(objectname)",
          ...filter,
          "refs/heads",
        ]).pipe(
          Effect.map(
            ({ stdout }) =>
              new Map(
                stdout.split("\n").map((line) => {
                  const [name = "", worktree = "", commit = ""] =
                    line.split("\0");
                  return [name, { worktree, commit }];
                }),
              ),
          ),
        );

      const all = yield* list();
      all.delete("");
      const wanted = main === undefined ? ["main", "master"] : [main];
      const target = wanted.find((name) => all.has(name));
      if (target === undefined) {
        return yield* MainBranchNotFound.make({
          branch: wanted.join(" or "),
          branches: [...all.keys()],
        });
      }
      const into = refOf(target);
      const merged = yield* list(`--merged=${into}`);
      const drivers = yield* git(
        [
          "config",
          "--null",
          "--name-only",
          "--get-regexp",
          String.raw`^merge\..*\.driver$`,
        ],
        [0, 1],
      );
      const env = driverEnv(drivers.stdout);
      const merge = (from: string, ...ok: ReadonlyArray<number>) =>
        git(["merge-tree", "--write-tree", into, from], [0, 1, ...ok], env);
      // With itself, it stays as it is. An older Git than 2.38 does not know this.
      const same = yield* merge(into, 128, 129);

      /** Its work is in the main branch, but in other commits. */
      const isSquashed = Effect.fnUntraced(function* (from: string) {
        if (same.exitCode !== 0) {
          return false;
        }
        const base = yield* git(["merge-base", into, from], [0, 1]);
        if (base.exitCode !== 0) {
          return false;
        }
        const work = yield* git(
          [
            "diff",
            "--quiet",
            "--no-ext-diff",
            "--no-textconv",
            base.stdout.trim(),
            from,
          ],
          [0, 1],
        );
        const result = yield* merge(from);
        return (
          work.exitCode === 1 &&
          result.exitCode === 0 &&
          result.stdout === same.stdout
        );
      });

      const names = [...all].flatMap(([name, { worktree }]) =>
        name === target || worktree !== "" ? [] : [name],
      );
      const found = yield* Effect.filter(
        names,
        (name) =>
          merged.has(name) ? Effect.succeed(true) : isSquashed(refOf(name)),
        { concurrency: 4 },
      );
      return {
        repository,
        main: target,
        branches: found.map((name) => ({
          name,
          commit: all.get(name)?.commit ?? "",
          how: merged.has(name) ? ("merged" as const) : ("squash" as const),
          delete: `git -C ${quote(repository)} branch ${merged.has(name) ? "-d" : "-D"} -- ${quote(name)}`,
        })),
        ...(same.exitCode === 0
          ? {}
          : {
              note: "This Git is older than 2.38, so only branches with commits in the main branch are found",
            }),
      };
    });
  }),
);
