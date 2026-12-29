import { Array, Effect, FileSystem, Option, Path } from "effect";
import { AbilitiesNotAdded, type TrustNotConfirmed } from "../errors.ts";
import { checkOut, parseSource } from "./git.ts";
import { loadFolders } from "./load.ts";
import type { Provided } from "./modules.ts";
import {
  findOffer,
  hasCode,
  isHelper,
  importsOf,
  type Offer,
  offerOf,
  PLACES,
} from "./offer.ts";
import { digestOf, readOrigin, writeOrigin } from "./origin.ts";

/** Check every link before opening any file, including in the staged copy. */
export const checkedEntries = Effect.fnUntraced(function* <E extends object>(
  folder: string,
  linked: E,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const isLink = (path: string) => fs.readLink(path).pipe(Effect.isSuccess);
  if (yield* isLink(folder)) {
    return yield* Effect.fail(linked);
  }
  const entries = yield* fs.readDirectory(folder, { recursive: true });
  for (const entry of entries) {
    if (yield* isLink(paths.join(folder, entry))) {
      return yield* Effect.fail(linked);
    }
  }
  return entries;
});

/** The abilities in `root` that `names` asks for, and those that they use. */
const choose = Effect.fnUntraced(function* (
  { root, names: offered, helpers }: Offer,
  names: ReadonlyArray<string>,
  mode: "local" | "namespaced" | "share",
  provided: Provided,
  failed: (reason: string) => AbilitiesNotAdded,
) {
  const paths = yield* Path.Path;
  const graph = new Map<string, ReadonlySet<string>>();
  const chosen = new Set(names.length > 0 ? names : offered);
  // New dependencies join the queue only once, even in a cycle.
  for (const name of chosen) {
    if (names.includes(name) && !offered.includes(name)) {
      return yield* failed(
        `It has no ability ${name}. It has ${offered.join(", ")}`,
      );
    }
    if (mode === "local" && provided.names.has(name)) {
      return yield* failed(`Suco has its own ability ${name}`);
    }
    const subject = mode === "share" && names.includes(name) ? "It" : name;
    const entries = yield* checkedEntries(
      paths.join(root, name),
      failed(`${subject} has a link, which Suco does not copy`),
    );
    const needs = yield* importsOf(root, name, entries, provided, failed);
    graph.set(name, needs);
    for (const needed of needs) {
      if (!offered.includes(needed) && !helpers.includes(needed)) {
        return yield* failed(
          `${name} imports a file that is not in the folder of an ability`,
        );
      }
      chosen.add(needed);
    }
  }
  return graph;
});

/** Fails if these folders must not count. It gets the digest of what Suco has copied of each. */
export type Check = (
  digests: ReadonlyMap<string, string>,
) => Effect.Effect<void, TrustNotConfirmed>;

interface Change {
  readonly name: string;
  readonly target: string;
  readonly replace: boolean;
}

/** Never replace local work or change a helper for an omitted ability. */
const plan = Effect.fnUntraced(function* (
  home: string,
  digests: ReadonlyMap<string, string>,
  repository: string,
  isTrust: boolean,
  failed: (reason: string) => AbilitiesNotAdded,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const changes: Array<Change> = [];
  const affected = new Set<string>();
  for (const [name, digest] of digests) {
    const target = paths.join(home, name);
    if (!isTrust && (yield* fs.readLink(target).pipe(Effect.isSuccess))) {
      return yield* failed(`You have your own ability in ${target}`);
    }
    const replace = yield* fs.exists(target);
    changes.push({ name, target, replace });
    if (isTrust) {
      continue;
    }
    let previous: string | undefined;
    if (replace) {
      const origin = yield* readOrigin(target).pipe(
        Effect.mapError(() => failed(`You have your own ability in ${target}`)),
      );
      if (origin.repository !== repository) {
        return yield* failed(
          `The ability in ${target} is from ${origin.repository}`,
        );
      }
      const changed = failed(
        `You changed ${target}. Remove that folder to replace it`,
      );
      const entries = yield* checkedEntries(target, changed);
      previous = origin.digest;
      if (previous !== (yield* digestOf(target, entries))) {
        return yield* changed;
      }
    }
    if (isHelper(name) && previous !== digest) {
      affected.add(name);
    }
  }
  if (affected.size === 0) {
    return changes;
  }
  const others = (yield* fs.readDirectory(home)).filter(
    (name) => !digests.has(name) && !isHelper(name),
  );
  const omitted = yield* Effect.filter(others, (name) =>
    readOrigin(paths.join(home, name)).pipe(
      Effect.map((origin) => {
        // Older copies did not record imports. They may use any helper.
        const { imports } = origin;
        return (
          origin.repository === repository &&
          (imports === undefined ||
            Object.keys(imports).some((key) => affected.has(key)))
        );
      }),
      Effect.orElseSucceed(() => false),
    ),
  );
  if (omitted.length > 0) {
    return yield* failed(
      "Update all abilities using the changed helper together. Include " +
        omitted.join(", "),
    );
  }
  return changes;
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
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const undo: Array<Move> = [];
  const move = Effect.fnUntraced(function* (from: string, to: string) {
    yield* fs.rename(from, to);
    undo.unshift([to, from]);
  });
  yield* Effect.gen(function* () {
    for (const { name, target, replace } of changes) {
      if (replace) {
        yield* move(target, paths.join(area.path, name + ".old"));
      }
      yield* move(paths.join(area.path, name), target);
    }
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      restore(area, undo).pipe(Effect.andThen(Effect.fail(error))),
    ),
    Effect.uninterruptible,
  );
});

/** Fail with all reasons if one of the abilities `names` in `root` does not load. This runs their code. */
const checkLoads = Effect.fnUntraced(function* (
  root: string,
  names: ReadonlyArray<string>,
  provided: Provided,
) {
  const paths = yield* Path.Path;
  const abilities = names
    .filter((name) => !isHelper(name))
    .map((name) => ({ name, folder: paths.join(root, name) }));
  const loaded = yield* loadFolders(abilities, provided);
  const [, mistakes] = Array.separate(loaded.values());
  if (mistakes.length > 0) {
    return yield* Effect.fail(
      mistakes
        .map(
          ({ folder, reason }) =>
            `${paths.basename(folder)} does not work: ${reason}`,
        )
        .join("; "),
    );
  }
});

/**
 * Copy abilities of `offer` to `directory`, or to the folder of the `namespace` in
 * it, with those that they use. Without `names`, copy all. In a folder of the user, it
 * replaces an ability only if it came from the same repository and the user did not change
 * it. Only `suco trust` runs their code, after `check`, to see if they work.
 */
export const copyAbilities = Effect.fnUntraced(function* (options: {
  readonly offer: Offer;
  readonly names: ReadonlyArray<string>;
  readonly directory: string;
  readonly namespace?: string | undefined;
  readonly provided: Provided;
  readonly origin: { readonly repository: string; readonly commit?: string };
  /** Whether this is `suco trust`. Its `directory` has only copies that Suco made, and can always replace. */
  readonly isTrust: boolean;
  /** Suco calls this after the copy, and before it runs or installs anything. */
  readonly check: Check;
}) {
  const { directory, namespace, offer, origin } = options;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const failed = (reason: string) =>
    AbilitiesNotAdded.make({ repository: origin.repository, reason });

  const copy = Effect.gen(function* () {
    const graph = yield* choose(
      offer,
      options.names,
      namespace === undefined ? "local" : "namespaced",
      options.provided,
      failed,
    );
    const names = [...graph.keys()].toSorted();
    // On the same disk as the target, so that a rename is enough at the end.
    yield* fs.makeDirectory(directory, { recursive: true });
    const area = yield* stagingArea(directory, origin.repository);
    const digests = new Map<string, string>();
    for (const name of names) {
      const folder = paths.join(area.path, name);
      yield* fs.copy(paths.join(offer.root, name), folder);
      const entries = yield* checkedEntries(
        folder,
        failed(`${name} has a link, which Suco does not copy`),
      );
      digests.set(name, yield* digestOf(folder, entries));
    }
    // After the copy, so that a yes is for exactly the files that run.
    yield* options.check(digests);
    if (options.isTrust) {
      yield* checkLoads(area.path, names, options.provided).pipe(
        Effect.mapError((reason) =>
          failed(reason.replaceAll(area.path, offer.root)),
        ),
      );
    }
    for (const [name, digest] of digests) {
      // Follow all imports once, including cycles, but omit the folder itself.
      const folders = new Set(graph.get(name));
      const imports: Record<string, string> = {};
      for (const folder of folders) {
        const dependency = digests.get(folder);
        if (dependency === undefined) {
          return yield* failed(
            `${name} imports a file that is not in the folder of an ability`,
          );
        }
        if (folder !== name) {
          imports[folder] = dependency;
        }
        for (const needed of graph.get(folder) ?? []) {
          folders.add(needed);
        }
      }
      yield* writeOrigin(paths.join(area.path, name), {
        ...origin,
        digest,
        imports,
      });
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
    const changes = yield* plan(
      home,
      digests,
      origin.repository,
      options.isTrust,
      failed,
    );
    yield* install(changes, area);
    return {
      ...origin,
      // If the user trusts these, show the helpers too, because the user also trusts them.
      abilities: names
        .filter((name) => options.isTrust || !isHelper(name))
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
export const checkOffered = (offer: Offer, name: string, provided: Provided) =>
  choose(offer, [name], "share", provided, (reason) =>
    AbilitiesNotAdded.make({ repository: offer.root, reason }),
  );

/** The abilities that Suco has, but not built in. People add them by a name, such as `github-pages`. */
export interface OfSuco {
  readonly names: ReadonlyArray<string>;
  /** Where a folder for each name is. A compiled Suco has none, and gets them from GitHub. */
  readonly directory: Option.Option<string>;
  /** The tag of this version of Suco. */
  readonly ref: string;
}

/** Copy abilities of Suco or of a Git repository to `directory`. */
export const addAbilities = Effect.fnUntraced(function* (options: {
  readonly source: string;
  readonly names: ReadonlyArray<string>;
  readonly directory: string;
  /** Whether `directory` has a folder for the abilities of each owner. */
  readonly hasNamespaces: boolean;
  readonly provided: Provided;
  readonly ofSuco: OfSuco;
}) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const { repository, ref, namespace, name } = yield* parseSource(
    options.source,
  );
  const failed = (reason: string) =>
    AbilitiesNotAdded.make({ repository, reason });
  const copy = Effect.fnUntraced(function* (offer: Offer, commit?: string) {
    const other = options.names.find(
      (one) => options.ofSuco.names.includes(one) && !offer.names.includes(one),
    );
    if (name !== undefined && other !== undefined) {
      return yield* failed(
        `${other} is no ability of ${name}. Add them one after the other: suco add ${name}, and then suco add ${other}`,
      );
    }
    return yield* copyAbilities({
      ...options,
      namespace: options.hasNamespaces ? namespace : undefined,
      offer,
      origin: { repository, ...(commit === undefined ? {} : { commit }) },
      isTrust: false,
      check: () => Effect.void,
    });
  });

  return yield* Effect.gen(function* () {
    const { ofSuco } = options;
    if (name !== undefined && ref === undefined) {
      if (!ofSuco.names.includes(name)) {
        return yield* failed(
          `Suco has no abilities with the name ${name}. It has ${ofSuco.names.join(", ")}. For a folder on this computer, use ./${name}`,
        );
      }
      const local = Option.map(ofSuco.directory, (directory) =>
        paths.join(directory, name),
      );
      if (Option.isSome(local) && (yield* fs.exists(local.value))) {
        return yield* copy(yield* offerOf(local.value));
      }
    }
    const places = name === undefined ? PLACES : [`abilities/${name}`];
    const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "suco-" });
    const commit = yield* checkOut(
      repository,
      ref ?? ofSuco.ref,
      checkout,
      places,
    );
    const offer = yield* findOffer(checkout, places);
    return Option.isNone(offer)
      ? yield* failed("It has no abilities")
      : yield* copy(offer.value, commit);
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", ({ message }) => failed(message)),
  );
});
