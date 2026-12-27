import { Clock, Effect, FileSystem, Path, Schema } from "effect";
import { makeGit } from "../_git/index.ts";
import {
  FolderUnreadable,
  GitRepository,
  ReadGitRepositories,
} from "./contract.ts";

const DAY = 86_400_000;
const decode = Schema.decodeUnknownEffect(GitRepository);
/** An empty text is not the number 0. */
const numberIn = (text: string | undefined) => Number(text || undefined);

interface Place {
  readonly folder: string;
  /** It has no files of its own, as a server has it. */
  readonly isBare?: boolean;
  readonly problem?: string;
}

export const ReadGitRepositoriesImplementation = ReadGitRepositories.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const gitIn = yield* makeGit;

    /** Each repository in a folder, and each folder that it cannot read. */
    const find = (
      folder: string,
      depth: number,
    ): Effect.Effect<ReadonlyArray<Place>> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectoryEntries(folder);
        const names = new Set(entries.map(({ name }) => name));
        const isBare =
          !names.has(".git") &&
          ["HEAD", "objects", "config", "refs"].every((name) =>
            names.has(name),
          );
        const here = isBare || names.has(".git") ? [{ folder, isBare }] : [];
        const folders = entries.filter(
          ({ name, type }) => type === "Directory" && name !== ".git",
        );
        const below = yield* Effect.forEach(
          isBare || depth === 0 ? [] : folders,
          ({ name }) => find(paths.join(folder, name), depth - 1),
        );
        return [...here, ...below.flat()];
      }).pipe(
        Effect.catch(({ message }) =>
          Effect.succeed([{ folder, problem: message }]),
        ),
      );

    const look = Effect.fnUntraced(function* (
      { folder, isBare, path }: Place & { readonly path: string },
      timeoutSeconds: number | undefined,
    ) {
      // Without this, Git gives no status of a repository without files.
      const place = isBare
        ? [`--git-dir=${folder}`, `--work-tree=${folder}`]
        : [];
      const git = (...args: ReadonlyArray<string>) =>
        gitIn(folder, timeoutSeconds)([...place, ...args]);
      const status = yield* git(
        "status",
        "--porcelain=v2",
        "--branch",
        "--show-stash",
        "--untracked-files=normal",
      );
      const lines = status.stdout.split("\n").filter(Boolean);
      const facts = new Map(
        lines.flatMap((line) => {
          const [, name, value] = /^# (\S+) (.+)$/u.exec(line) ?? [];
          return name === undefined ? [] : [[name, value] as const];
        }),
      );
      const branch = facts.get("branch.head");
      // Such as +2 -0. It is not there without an upstream.
      const ahead = facts.get("branch.ab");
      const hasCommit = facts.get("branch.oid") !== "(initial)";
      const last = hasCommit
        ? yield* git("log", "-1", "--format=%ct")
        : undefined;
      const age =
        (yield* Clock.currentTimeMillis) - numberIn(last?.stdout.trim()) * 1000;
      return yield* decode({
        path,
        branch: branch === "(detached)" ? null : branch,
        changes: isBare ? 0 : lines.length - facts.size,
        unpushed:
          ahead === undefined ? null : numberIn(/\d+/u.exec(ahead)?.[0]),
        stashes: Number(facts.get("stash") ?? 0),
        lastCommitDaysAgo: hasCommit
          ? Math.max(0, Math.floor(age / DAY))
          : null,
      });
    });

    return Effect.fn(function* ({
      folder = ".",
      maxDepth = 3,
      maxRepositories = 50,
      timeoutSeconds,
    }) {
      const root = paths.resolve(folder);
      yield* fs
        .readDirectory(root)
        .pipe(
          Effect.mapError(({ message }) =>
            FolderUnreadable.make({ folder: root, reason: message }),
          ),
        );
      const places = (yield* find(root, maxDepth)).map((place) => ({
        ...place,
        path: paths.relative(root, place.folder) || ".",
      }));
      const [repositories, unreadable] = yield* Effect.partition(
        places
          .toSorted((a, b) => a.path.localeCompare(b.path))
          .slice(0, maxRepositories),
        (place) =>
          place.problem === undefined
            ? look(place, timeoutSeconds).pipe(
                Effect.catchTags({
                  CommandFailed: ({ reason }) => Effect.fail(reason),
                  SchemaError: ({ message }) => Effect.fail(message),
                }),
                Effect.mapError((reason) => ({ path: place.path, reason })),
              )
            : Effect.fail({ path: place.path, reason: place.problem }),
        { concurrency: 4 },
      );
      return {
        repositories,
        unreadable,
        more: places.length > maxRepositories,
      };
    });
  }),
);
