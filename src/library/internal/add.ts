import { Effect, FileSystem, Option, Path } from "effect";
import { AbilitiesNotAdded } from "../errors.ts";
import { checkOut, parseSource } from "./git.ts";
import { findAbilities, importsOf } from "./offer.ts";
import { readOrigin, writeOrigin } from "./origin.ts";

type IsProvided = (specifier: string) => boolean;

/** The abilities in `root` that `names` asks for, and those that they use. */
const choose = Effect.fnUntraced(function* (
  { root, names: offered }: { root: string; names: ReadonlyArray<string> },
  names: ReadonlyArray<string>,
  isProvided: IsProvided,
  failed: (reason: string) => AbilitiesNotAdded,
) {
  // This grows while the loop reads it.
  const chosen = new Set(names.length > 0 ? names : offered);
  for (const name of chosen) {
    if (!offered.includes(name)) {
      return yield* failed(
        `It has no ability ${name}. It has ${offered.join(", ")}`,
      );
    }
    if (isProvided(`suco/abilities/${name}`)) {
      return yield* failed(`Suco has its own ability ${name}`);
    }
    const { needs, refused } = yield* importsOf(root, name, isProvided).pipe(
      Effect.catchTag("NotTypeScript", ({ message }) => failed(message)),
    );
    if (refused.size > 0) {
      return yield* failed(
        `${name} imports ${[...refused].join(", ")}, which an ability cannot use`,
      );
    }
    for (const needed of needs) {
      if (!offered.includes(needed)) {
        return yield* failed(
          `${name} imports a file that is not in the folder of an ability`,
        );
      }
      chosen.add(needed);
    }
  }
  return [...chosen].toSorted();
});

/**
 * Whether there is an ability at `target` to replace. It fails if that is work of
 * the user, or comes from another repository.
 */
const replaces = Effect.fnUntraced(function* (
  target: string,
  repository: string,
  failed: (reason: string) => AbilitiesNotAdded,
) {
  const fs = yield* FileSystem.FileSystem;
  const isLink = yield* fs.readLink(target).pipe(Effect.isSuccess);
  if (!isLink && !(yield* fs.exists(target))) {
    return false;
  }
  const origin = isLink
    ? Option.none()
    : yield* readOrigin(target).pipe(Effect.option);
  if (Option.isNone(origin)) {
    return yield* failed(`You have your own ability in ${target}`);
  }
  if (origin.value.repository !== repository) {
    return yield* failed(
      `The ability in ${target} is from ${origin.value.repository}`,
    );
  }
  if (origin.value.changed) {
    return yield* failed(
      `You changed ${target}. Remove that folder to replace it`,
    );
  }
  return true;
});

/**
 * Copy abilities of a Git repository to `directory`, with those that they use
 * from the same repository. Without `names`, copy all. This does not run their
 * code. It replaces an ability only if it came from the same repository and the
 * user did not change it.
 */
export const addAbilities = Effect.fnUntraced(function* (options: {
  readonly source: string;
  readonly names: ReadonlyArray<string>;
  readonly directory: string;
  readonly isProvided: IsProvided;
}) {
  const { directory } = options;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const { repository, ref } = yield* parseSource(options.source);
  const failed = (reason: string) =>
    AbilitiesNotAdded.make({ repository, reason });

  const add = Effect.gen(function* () {
    const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "suco-" });
    const commit = yield* checkOut(repository, ref, checkout);
    const offer = yield* findAbilities(checkout);
    if (Option.isNone(offer)) {
      return yield* failed("It has no abilities");
    }
    const { root } = offer.value;
    const names = yield* choose(
      offer.value,
      options.names,
      options.isProvided,
      failed,
    );

    // On the same disk as the target, so that a rename is enough at the end.
    yield* fs.makeDirectory(directory, { recursive: true });
    const work = yield* fs.makeTempDirectoryScoped({
      directory,
      prefix: ".adding-",
    });
    yield* Effect.forEach(names, (name) => {
      const copy = paths.join(work, name);
      return fs
        .copy(paths.join(root, name), copy)
        .pipe(Effect.andThen(writeOrigin(copy, { repository, commit })));
    });

    // Check all as late as possible: the user can work there in the meantime.
    const changes = yield* Effect.forEach(names, (name) => {
      const target = paths.join(directory, name);
      return replaces(target, repository, failed).pipe(
        Effect.map((replace) => ({ name, target, replace })),
      );
    });
    yield* Effect.forEach(changes, ({ name, target, replace }) => {
      const old = paths.join(work, `${name}.old`);
      // This fails if there is a folder at the target that was not there before.
      const place = fs.rename(paths.join(work, name), target);
      return replace
        ? fs
            .rename(target, old)
            .pipe(
              Effect.andThen(
                place.pipe(Effect.tapError(() => fs.rename(old, target))),
              ),
              Effect.uninterruptible,
            )
        : place;
    });
    return { repository, commit, abilities: names };
  });

  return yield* add.pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", ({ message }) => failed(message)),
  );
});
