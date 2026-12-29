import { Cache, Effect, FileSystem, Option, Path, Schema } from "effect";
import { AbilitiesNotAdded } from "../errors.ts";
import { type Check, checkedEntries, copyAbilities } from "./add.ts";
import { OF_SUCO } from "./git.ts";
import type { Provided } from "./modules.ts";
import { type AbilityFolder, offerOf } from "./offer.ts";
import { digestOf, readOrigin } from "./origin.ts";

/**
 * The abilities of a project are in the folder `source`, which everybody who works on the project
 * can change. Suco runs only its own copy in `directory`. It makes that copy when the user trusts
 * them.
 */
export interface ProjectAbilities {
  /** The same for all worktrees of a repository. */
  readonly project: string;
  readonly source: string;
  readonly directory: string;
}

export interface TrustedRevision {
  readonly digest: string;
  readonly imports: Readonly<Record<string, string>>;
}

/** Can refuse to trust `folders`. Of these, `added` are from other people, by `suco add`. */
export type CheckTrust = (
  folders: ReadonlyArray<string>,
  added: ReadonlyArray<string>,
) => ReturnType<Check>;

const quote = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

/**
 * Trust the current files of the abilities `names`, and of all folders that they use, after
 * `check`. `check` gets only the folders that the user does not trust yet as they are now. So an
 * agent can use a trusted ability in its own.
 */
export const trustAbilities = Effect.fnUntraced(function* (
  { project, source, directory }: ProjectAbilities,
  names: ReadonlyArray<string>,
  provided: Provided,
  check: CheckTrust,
) {
  const paths = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const isNew = ([name, now]: readonly [string, string]) =>
    readOrigin(paths.join(directory, name)).pipe(
      Effect.map(
        // Suco does not load a copy without `imports`, which an old version made.
        ({ digest, imports }) => imports === undefined || digest !== now,
      ),
      Effect.orElseSucceed(() => true),
    );
  /** Whether `suco add` got it from other people. Without a file that says so, nobody added it. */
  const isAdded = (name: string) =>
    readOrigin(paths.join(source, name)).pipe(
      Effect.map(({ repository }) => repository !== OF_SUCO),
      Effect.orElseSucceed(() => false),
    );
  return yield* copyAbilities({
    offer: yield* offerOf(source),
    names,
    directory,
    provided,
    origin: { repository: project },
    isTrust: true,
    check: (digests) =>
      Effect.gen(function* () {
        const all = yield* Effect.filter(digests, isNew);
        const changed = all.map(([name]) => name);
        yield* check(changed, yield* Effect.filter(changed, isAdded));
      }).pipe(Effect.provideContext(context)),
  });
});

/**
 * The copies that are still the same as the files in the project. A warning names all others. If
 * one of `others` has the name of a copy, the copy is only for those of the project that use it. So
 * it gets a name that the catalogue does not offer. `others` has the folder of each, if it has one.
 */
export const trustedFolders = Effect.fnUntraced(function* (
  { source, directory }: ProjectAbilities,
  others: ReadonlyMap<string, string | undefined>,
) {
  const paths = yield* Path.Path;
  const { names, helpers } = yield* offerOf(source);
  // A shared helper only needs one read per tree, never across starts.
  const digests = yield* Cache.make({
    capacity: 2 * (names.length + helpers.length),
    lookup: (folder: string) => digestOf(folder),
  });
  /** The other folders that a current copy uses. */
  const usedBy = Effect.fnUntraced(function* (name: string) {
    // Without a trusted copy, do not read project code.
    const copy = paths.join(directory, name);
    const { digest, imports } = yield* readOrigin(copy);
    if (imports === undefined) {
      return Option.none();
    }
    for (const [folder, expected] of [
      [name, digest],
      ...Object.entries(imports),
    ] as const) {
      const installed = paths.join(directory, folder);
      const project = paths.join(source, folder);
      if (
        expected !== (yield* Cache.get(digests, installed)) ||
        expected !== (yield* Cache.get(digests, project))
      ) {
        return Option.none();
      }
    }
    return Option.some(Object.keys(imports));
  });

  /** Each copy that is current, and what it uses. */
  const current = new Map<string, ReadonlyArray<string>>();
  for (const name of [...names, ...helpers]) {
    const uses = yield* usedBy(name).pipe(
      Effect.orElseSucceed(() => Option.none()),
    );
    if (Option.isSome(uses)) {
      current.set(name, uses.value);
    }
  }
  const taken = names.filter((name) => others.has(name));
  const free = names.filter((name) => !others.has(name));
  // If one that it uses is left out, it must not get another ability with that name.
  const offered = free.filter((name) =>
    current.get(name)?.every((folder) => current.has(folder)),
  );
  const untrusted = free.filter((name) => !offered.includes(name));
  // With the same files in both places, as after two times `suco add`, it does not matter which one runs.
  const different = yield* Effect.filter(taken, (name) =>
    Effect.zipWith(
      Cache.get(digests, others.get(name) ?? ""),
      Cache.get(digests, paths.join(source, name)),
      (other, own) => other !== own,
    ).pipe(Effect.orElseSucceed(() => true)),
  );
  if (different.length > 0) {
    yield* Effect.logWarning(
      `Suco does not offer abilities of this project, because other abilities have their names: ${different.join(", ")}. Others of this project can still use them`,
    );
  }
  if (untrusted.length > 0) {
    // The project chooses this path, which can have line breaks.
    const quoted = yield* quote(source).pipe(Effect.orDie);
    // No command for all of them: it would invite to trust what nobody has read.
    const name = untrusted.length === 1 ? untrusted[0] : "<name>";
    yield* Effect.logWarning(
      `Suco leaves out abilities of this project that you do not trust as they are now: ${untrusted.join(", ")}.`,
      `Read what you need, and what it imports, in ${quoted}, then run: suco trust ${name}`,
    );
  }
  const used = new Set(offered.flatMap((name) => current.get(name) ?? []));
  return [...offered, ...taken.filter((name) => used.has(name))].map(
    (name): AbilityFolder => ({
      name: others.has(name) ? `${name} (of this project)` : name,
      folder: paths.join(directory, name),
    }),
  );
});

/** Snapshot trusted project code in the caller's scope, with its complete revision. */
export const snapshotTrustedFolders = Effect.fnUntraced(function* (
  project: ProjectAbilities,
  others: ReadonlyMap<string, string | undefined>,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const offered = yield* trustedFolders(project, others);
  const available = yield* offerOf(project.source);
  const permitted = new Set([...available.names, ...available.helpers]);
  const names = new Set<string>();
  for (const { folder } of offered) {
    const name = paths.basename(folder);
    const origin = yield* readOrigin(folder);
    names.add(name);
    for (const dependency of Object.keys(origin.imports ?? {})) {
      names.add(dependency);
    }
  }
  const snapshot = yield* fs.makeTempDirectoryScoped({
    prefix: "suco-project-",
  });
  for (const name of names) {
    if (!permitted.has(name)) {
      return yield* AbilitiesNotAdded.make({
        repository: project.project,
        reason: "Invalid trusted dependency",
      });
    }
    const source = paths.join(project.directory, name);
    yield* checkedEntries(
      source,
      AbilitiesNotAdded.make({
        repository: project.project,
        reason: "Trusted folder contains a link",
      }),
    );
    const target = paths.join(snapshot, name);
    yield* fs.copy(source, target);
    yield* checkedEntries(
      target,
      AbilitiesNotAdded.make({
        repository: project.project,
        reason: "Snapshot contains a link",
      }),
    );
  }
  const folders = yield* trustedFolders(
    { ...project, directory: snapshot },
    others,
  );
  if (folders.length !== offered.length) {
    return yield* AbilitiesNotAdded.make({
      repository: project.project,
      reason: "Trusted abilities changed while loading",
    });
  }
  const revisions = new Map<string, TrustedRevision>();
  for (const { name, folder } of folders) {
    const { digest, imports } = yield* readOrigin(folder);
    revisions.set(name, { digest, imports: imports ?? {} });
  }
  return { folders, revisions };
});

/** Compare the current trust record with the exact graph loaded by a generation. */
export const matchesTrustedRevision = Effect.fnUntraced(function* (
  project: ProjectAbilities,
  name: string,
  revision: TrustedRevision | undefined,
) {
  if (revision === undefined) {
    return false;
  }
  const folders = yield* trustedFolders(project, new Map());
  const folder = folders.find((item) => item.name === name)?.folder;
  if (folder === undefined) {
    return false;
  }
  const { digest, imports } = yield* readOrigin(folder);
  const entries = Object.entries(imports ?? {});
  return (
    digest === revision.digest &&
    entries.length === Object.keys(revision.imports).length &&
    entries.every(([key, value]) => revision.imports[key] === value)
  );
});
