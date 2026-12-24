import { Effect, FileSystem, Option, Path } from "effect";
import { AbilitiesNotAdded } from "../errors.ts";
import { checkOut, parseSource } from "./git.ts";
import { findOffer, hasCode, importsOf, type Offer } from "./offer.ts";
import { digestOf, readOrigin, writeOrigin } from "./origin.ts";

type IsProvided = (specifier: string) => boolean;

/** The abilities in `root` that `names` asks for, and those that they use. */
const choose = Effect.fnUntraced(function* (
  { root, names: offered }: Offer,
  names: ReadonlyArray<string>,
  namespace: string | undefined,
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
    if (namespace === undefined && isProvided(`suco/abilities/${name}`)) {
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
  if (origin.value.digest !== (yield* digestOf(target))) {
    return yield* failed(
      `You changed ${target}. Remove that folder to replace it`,
    );
  }
  return true;
});

/** A link leads to files that nobody has seen, and that can change. */
const hasLink = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const isLink = (path: string) => fs.readLink(path).pipe(Effect.isSuccess);
  if (yield* isLink(folder)) {
    return true;
  }
  const entries = yield* fs.readDirectory(folder, { recursive: true });
  const links = yield* Effect.filter(entries, (entry) =>
    isLink(paths.join(folder, entry)),
  );
  return links.length > 0;
});

/**
 * Copy abilities of `offer` to `directory`, or to the folder of the `namespace` in
 * it, with those that they use. Without `names`, copy all. This does not run their
 * code. In a folder of the user, it replaces an ability only if it came from the
 * same repository and the user did not change it.
 */
export const copyAbilities = Effect.fnUntraced(function* (options: {
  readonly offer: Offer;
  readonly names: ReadonlyArray<string>;
  readonly directory: string;
  readonly namespace?: string | undefined;
  readonly isProvided: IsProvided;
  readonly origin: { readonly repository: string; readonly commit?: string };
  /** Whether `directory` has only copies of Suco, which it can always replace. */
  readonly isSucos: boolean;
}) {
  const { directory, namespace, offer, origin } = options;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const failed = (reason: string) =>
    AbilitiesNotAdded.make({ repository: origin.repository, reason });

  const copy = Effect.gen(function* () {
    const names = yield* choose(
      offer,
      options.names,
      namespace,
      options.isProvided,
      failed,
    );
    // On the same disk as the target, so that a rename is enough at the end.
    yield* fs.makeDirectory(directory, { recursive: true });
    const work = yield* fs.makeTempDirectoryScoped({
      directory,
      prefix: ".adding-",
    });
    for (const name of names) {
      const folder = paths.join(work, name);
      yield* fs.copy(paths.join(offer.root, name), folder);
      if (yield* hasLink(folder)) {
        return yield* failed(`${name} has a link, which Suco does not copy`);
      }
      yield* writeOrigin(folder, origin);
    }

    // Check all as late as possible: the user can work there in the meantime.
    const home = paths.join(directory, namespace ?? "");
    if (namespace !== undefined && (yield* fs.exists(home))) {
      const isLink = yield* fs.readLink(home).pipe(Effect.isSuccess);
      if (isLink || (yield* hasCode(home))) {
        return yield* failed(`You have your own folder ${home}`);
      }
    }
    yield* fs.makeDirectory(home, { recursive: true });
    const changes = yield* Effect.forEach(names, (name) => {
      const target = paths.join(home, name);
      const isThere = options.isSucos
        ? fs.exists(target)
        : replaces(target, origin.repository, failed);
      return isThere.pipe(Effect.map((replace) => ({ name, target, replace })));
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
    return {
      ...origin,
      abilities: names.map((name) =>
        namespace === undefined ? name : `${namespace}/${name}`,
      ),
    };
  });

  return yield* copy.pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", ({ message }) => failed(message)),
  );
});

/** Fail if `add` would refuse the ability `name` of a repository. */
export const checkOffered = Effect.fnUntraced(function* (
  offer: Offer,
  name: string,
  isProvided: IsProvided,
) {
  const paths = yield* Path.Path;
  const failed = (reason: string) =>
    AbilitiesNotAdded.make({ repository: offer.root, reason });
  // On GitHub each repository has an owner, so each ability gets a namespace.
  yield* choose(offer, [name], "shared", isProvided, failed);
  if (yield* hasLink(paths.join(offer.root, name))) {
    return yield* failed("It has a link, which Suco does not copy");
  }
  return undefined;
});

/** Copy abilities of a Git repository to `directory`. */
export const addAbilities = Effect.fnUntraced(function* (options: {
  readonly source: string;
  readonly names: ReadonlyArray<string>;
  readonly directory: string;
  readonly isProvided: IsProvided;
}) {
  const fs = yield* FileSystem.FileSystem;
  const { repository, ref, namespace } = yield* parseSource(options.source);
  const failed = (reason: string) =>
    AbilitiesNotAdded.make({ repository, reason });

  return yield* Effect.gen(function* () {
    const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "suco-" });
    const commit = yield* checkOut(repository, ref, checkout);
    const offer = yield* findOffer(checkout);
    if (Option.isNone(offer)) {
      return yield* failed("It has no abilities");
    }
    return yield* copyAbilities({
      ...options,
      namespace,
      offer: offer.value,
      origin: { repository, commit },
      isSucos: false,
    });
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", ({ message }) => failed(message)),
  );
});
