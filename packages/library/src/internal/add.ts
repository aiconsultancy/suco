import { Effect, FileSystem, Option, Path } from "effect";
import { AbilitiesNotAdded } from "../errors.ts";
import { checkOut, parseSource } from "./git.ts";
import type { Provided } from "./modules.ts";
import {
  findOffer,
  hasCode,
  isHelper,
  importsOf,
  type Offer,
} from "./offer.ts";
import { digestOf, readOrigin, writeOrigin } from "./origin.ts";

/** The abilities in `root` that `names` asks for, and those that they use. */
const choose = Effect.fnUntraced(function* (
  { root, names: offered, helpers }: Offer,
  names: ReadonlyArray<string>,
  namespace: string | undefined,
  provided: Provided,
  failed: (reason: string) => AbilitiesNotAdded,
) {
  const dependencies = new Map<string, ReadonlyArray<string>>();
  // This grows while the loop reads it.
  const chosen = new Set(names.length > 0 ? names : offered);
  for (const name of chosen) {
    if (
      !offered.includes(name) &&
      (!helpers.includes(name) || names.includes(name))
    ) {
      return yield* failed(
        `It has no ability ${name}. It has ${offered.join(", ")}`,
      );
    }
    if (namespace === undefined && provided.names.has(name)) {
      return yield* failed(`Suco has its own ability ${name}`);
    }
    const paths = yield* Path.Path;
    if (yield* hasLink(paths.join(root, name))) {
      return yield* failed(name + " has a link, which Suco does not copy");
    }
    const { needs, refused } = yield* importsOf(root, name, provided).pipe(
      Effect.catchTag("NotTypeScript", ({ message }) => failed(message)),
    );
    if (refused.size > 0) {
      return yield* failed(
        `${name} imports ${[...refused].join(", ")}, which an ability cannot use`,
      );
    }
    dependencies.set(name, [...needs]);
    for (const needed of needs) {
      if (!offered.includes(needed) && !helpers.includes(needed)) {
        return yield* failed(
          `${name} imports a file that is not in the folder of an ability`,
        );
      }
      chosen.add(needed);
    }
  }
  return { names: [...chosen].toSorted(), dependencies };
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
  if (
    (yield* hasLink(target)) ||
    origin.value.digest !== (yield* digestOf(target))
  ) {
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

interface Change {
  readonly name: string;
  readonly target: string;
  readonly replace: boolean;
}

/** A different helper would also update every installed consumer of that file. */
const protectConsumers = Effect.fnUntraced(function* (
  changes: ReadonlyArray<Change>,
  home: string,
  work: string,
  repository: string,
  failed: (reason: string) => AbilitiesNotAdded,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const affected = new Set<string>();
  for (const { name, target, replace } of changes) {
    if (
      isHelper(name) &&
      (!replace ||
        (yield* digestOf(target)) !== (yield* digestOf(paths.join(work, name))))
    ) {
      affected.add(name);
    }
  }
  if (affected.size === 0) {
    return;
  }
  const omitted: Array<string> = [];
  for (const name of yield* fs.readDirectory(home)) {
    const origin = yield* readOrigin(paths.join(home, name)).pipe(
      Effect.option,
    );
    if (Option.isSome(origin) && origin.value.repository === repository) {
      const { imports } = origin.value;
      // An earlier version of Suco did not write what an ability imports.
      const isAffected =
        imports === undefined ||
        Object.keys(imports).some((folder) => affected.has(folder));
      const isChanged = changes.some((change) => change.name === name);
      if (isAffected && !isHelper(name) && !isChanged) {
        omitted.push(name);
      }
    }
  }
  if (omitted.length > 0) {
    return yield* failed(
      "Update all abilities using the changed helper together. Include " +
        omitted.join(", "),
    );
  }
});

/** Leave the original folders available for manual recovery if restoration fails. */
export const stagingArea = Effect.fnUntraced(function* (
  directory: string,
  repository: string,
) {
  const fs = yield* FileSystem.FileSystem;
  return yield* Effect.acquireRelease(
    fs
      .makeTempDirectory({ directory, prefix: ".adding-" })
      .pipe(Effect.map((path) => ({ path, repository, retain: false }))),
    (area) =>
      area.retain
        ? Effect.void
        : fs
            .remove(area.path, { recursive: true, force: true })
            .pipe(Effect.orDie),
  );
});

type Area = Effect.Success<ReturnType<typeof stagingArea>>;
type Move = readonly [string, string];

export const restore = Effect.fnUntraced(function* (
  area: Area,
  undo: ReadonlyArray<Move>,
) {
  const fs = yield* FileSystem.FileSystem;
  const [, errors] = yield* Effect.partition(undo, ([from, to]) =>
    fs.rename(from, to),
  );
  if (errors.length > 0) {
    area.retain = true;
    return yield* AbilitiesNotAdded.make({
      repository: area.repository,
      reason: `Rollback incomplete. Recover original folders ending in .old from ${area.path}`,
    });
  }
});

/** Install only after all checks pass. Undo earlier renames if a later one fails. */
export const install = Effect.fnUntraced(function* (
  changes: ReadonlyArray<Change>,
  area: Area,
) {
  const work = area.path;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const undo: Array<Move> = [];
  const move = Effect.fnUntraced(function* (from: string, to: string) {
    yield* fs.rename(from, to);
    undo.unshift([to, from]);
  });
  yield* Effect.forEach(changes, ({ name, target, replace }) =>
    Effect.gen(function* () {
      if (replace) {
        yield* move(target, paths.join(work, name + ".old"));
      }
      yield* move(paths.join(work, name), target);
    }),
  ).pipe(
    Effect.catchTag("PlatformError", (error) =>
      restore(area, undo).pipe(Effect.andThen(Effect.fail(error))),
    ),
    Effect.uninterruptible,
  );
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
  readonly provided: Provided;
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
    const { names, dependencies } = yield* choose(
      offer,
      options.names,
      namespace,
      options.provided,
      failed,
    );
    // On the same disk as the target, so that a rename is enough at the end.
    yield* fs.makeDirectory(directory, { recursive: true });
    const area = yield* stagingArea(directory, origin.repository);
    const work = area.path;
    for (const name of names) {
      const folder = paths.join(work, name);
      yield* fs.copy(paths.join(offer.root, name), folder);
      if (yield* hasLink(folder)) {
        return yield* failed(`${name} has a link, which Suco does not copy`);
      }
    }
    for (const name of names) {
      // This grows while the loop reads it.
      const folders = new Set(dependencies.get(name));
      const imports: Record<string, string> = {};
      for (const folder of folders) {
        if (folder !== name) {
          imports[folder] = yield* digestOf(paths.join(work, folder));
        }
        for (const needed of dependencies.get(folder) ?? []) {
          folders.add(needed);
        }
      }
      yield* writeOrigin(paths.join(work, name), origin, imports);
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
    if (!options.isSucos) {
      yield* protectConsumers(changes, home, work, origin.repository, failed);
    }
    yield* install(changes, area);
    return {
      ...origin,
      // The user has to know all that they trust.
      abilities: names
        .filter((name) => options.isSucos || !isHelper(name))
        .map((name) =>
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
  provided: Provided,
) {
  const failed = (reason: string) =>
    AbilitiesNotAdded.make({ repository: offer.root, reason });
  const paths = yield* Path.Path;
  if (yield* hasLink(paths.join(offer.root, name))) {
    return yield* failed("It has a link, which Suco does not copy");
  }
  // On GitHub each repository has an owner, so each ability gets a namespace.
  yield* choose(offer, [name], "shared", provided, failed);
  return undefined;
});

/** Copy abilities of a Git repository to `directory`. */
export const addAbilities = Effect.fnUntraced(function* (options: {
  readonly source: string;
  readonly names: ReadonlyArray<string>;
  readonly directory: string;
  readonly provided: Provided;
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
