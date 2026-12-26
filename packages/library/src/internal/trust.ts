import { Cache, Effect, type FileSystem, Path, Schema } from "effect";
import type { Digest } from "effect/crypto";
import { type Check, copyAbilities } from "./add.ts";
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
  const context = yield* Effect.context<
    Digest.Digest | FileSystem.FileSystem | Path.Path
  >();
  const isNew = (name: string) =>
    Effect.zipWith(
      readOrigin(paths.join(directory, name)),
      digestOf(paths.join(source, name)),
      // Suco does not load a copy without `imports`, which an old version made.
      ({ digest, imports }, now) => imports === undefined || digest !== now,
    ).pipe(Effect.orElseSucceed(() => true));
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
    isSucos: true,
    check: (folders) =>
      Effect.gen(function* () {
        const changed = yield* Effect.filter(folders, isNew);
        yield* check(changed, yield* Effect.filter(changed, isAdded));
      }).pipe(Effect.provideContext(context)),
  });
});

/**
 * The copies that are still the same as the files in the project. A warning names all others. If
 * `isTaken` is true for a name, another ability has it, and trust does not help.
 */
export const trustedFolders = Effect.fnUntraced(function* (
  { source, directory }: ProjectAbilities,
  isTaken: (name: string) => boolean,
) {
  const paths = yield* Path.Path;
  const { names, helpers } = yield* offerOf(source);
  // A shared helper only needs one read per tree, never across starts.
  const digests = yield* Cache.make({
    capacity: 2 * (names.length + helpers.length),
    lookup: (folder: string) => digestOf(folder),
  });
  const isCurrent = Effect.fnUntraced(function* (name: string) {
    // Without a trusted copy, do not read project code.
    const copy = paths.join(directory, name);
    const { digest, imports } = yield* readOrigin(copy);
    if (imports === undefined) {
      return false;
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
        return false;
      }
    }
    return true;
  });

  const taken: Array<string> = [];
  const untrusted: Array<string> = [];
  const trusted: Array<AbilityFolder> = [];
  for (const name of names) {
    if (isTaken(name)) {
      taken.push(name);
    } else if (yield* isCurrent(name).pipe(Effect.orElseSucceed(() => false))) {
      trusted.push({ name, folder: paths.join(directory, name) });
    } else {
      untrusted.push(name);
    }
  }
  if (taken.length > 0) {
    yield* Effect.logWarning(
      `Suco leaves out abilities of this project, because other abilities have their names: ${taken.join(", ")}`,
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
  return trusted;
});
