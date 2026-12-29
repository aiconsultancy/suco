import { join, parse, resolve } from "node:path";
import { Effect, FileSystem, Layer, Option, Path, Record } from "effect";
import { Digest } from "effect/crypto";
import { UserDirectories } from "effect/persistence";
import { Provider } from "suco";
import { Catalogue } from "suco/catalogue";
import {
  AbilitiesNotAdded,
  addAbilities,
  type CheckTrust,
  foldersIn,
  loadAbilities,
  OF_SUCO,
  type OfSuco,
  type ProjectAbilities,
  type Provided,
  type TrustedRevision,
  shareAbilities,
  snapshotTrustedFolders,
  trustAbilities,
  trustedFolders,
} from "suco/library";
import { projectOf } from "suco/local";
import { version } from "suco/package.json";
import { binaryPath } from "./binary.ts";
import { modulesOfProviders, providers } from "./providers.ts";
import { TO_ADD } from "./to-add.ts";

// Combine the requirements of every provider before building the catalogue.
const { abilities: ownAbilities } = Provider("builtins", {
  abilities: providers.map(({ abilities }) => abilities).flat(),
});

/** What the abilities in folders get from Suco. */
export const provided: Provided = {
  // A workflow cannot use a secret reader.
  abilities: ownAbilities.filter(({ contract }) =>
    Option.isNone(contract.scheme),
  ),
  names: new Set([
    "code",
    ...ownAbilities.map(({ contract }) => contract.name),
  ]),
  modules: {
    effect: Effect.promise(() => import("effect")),
    "effect/encoding": Effect.promise(() => import("effect/encoding")),
    "effect/http": Effect.promise(() => import("effect/http")),
    "effect/process": Effect.promise(() => import("effect/process")),
    suco: Effect.promise(() => import("suco")),
    "suco/commands": Effect.promise(() => import("suco/commands")),
    "suco/http": Effect.promise(() => import("suco/http")),
    "suco/hide": Effect.promise(() => import("suco/hide")),
    "suco/services": Effect.promise(() => import("suco/services")),
    ...Record.map(modulesOfProviders, (exports) => Effect.succeed(exports)),
  },
};

/** Where the user keeps abilities for all projects. */
const ownDirectory = Effect.gen(function* () {
  const paths = yield* Path.Path;
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the home directory of each OS, and the Effect version is pinned
  const home = yield* UserDirectories.make().home;
  return paths.join(home, ".agents/abilities");
});

/** The abilities of the project that Suco runs in. */
export const projectAbilitiesAt = Effect.fnUntraced(function* (from: string) {
  const paths = yield* Path.Path;
  const { digestHex } = yield* Digest.Digest;
  const { root, id } = yield* projectOf(paths.resolve(from));
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the state directory of each OS, and the Effect version is pinned
  const state = yield* UserDirectories.make().state("suco");
  const name = yield* digestHex(Digest.sha256, new TextEncoder().encode(id));
  const abilities: ProjectAbilities = {
    project: id,
    source: paths.join(root, ".agents/abilities"),
    directory: paths.join(state, "trusted", name),
  };
  return { ...abilities, root };
});
export const projectAbilities = projectAbilitiesAt(".");

/**
 * First-party abilities are in the folder of Suco itself. A binary has them beside it only if it is
 * the one of exactly these sources, and never in another folder that looks the same. Else they come
 * from GitHub. This reads all sources, so it is only for `add`.
 */
const findOfSuco = (): OfSuco => {
  const own = resolve(import.meta.dir, "../../..");
  // In a compiled Suco, it is the root of the disk.
  const isBinary = own === parse(own).root;
  const root = isBinary ? resolve(process.execPath, "../../..") : own;
  return {
    names: TO_ADD,
    directory:
      isBinary && binaryPath(root) !== process.execPath
        ? Option.none()
        : Option.some(join(root, "abilities")),
    ref: `v${version}`,
  };
};

/** Where `suco add --project` puts abilities. */
const folderOfProject = Effect.fnUntraced(function* (source: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const project = yield* projectAbilities;
  const home = paths.resolve(yield* ownDirectory, "../..");
  const isHome = yield* fs.realPath(home).pipe(
    Effect.zipWith(fs.realPath(project.root), (a, b) => a === b),
    Effect.orElseSucceed(() => false),
  );
  // Suco runs all abilities there, and asks nobody to trust them.
  return isHome
    ? yield* AbilitiesNotAdded.make({
        repository: source,
        reason: `${home} is your home folder, and not a project. Leave out --project`,
      })
    : project.source;
});

/** Add abilities to those of the user or, with `isForProject`, to those of this project. */
export const add = Effect.fnUntraced(function* (options: {
  readonly source: string;
  readonly names: ReadonlyArray<string>;
  readonly isForProject: boolean;
}) {
  const directory = yield* options.isForProject
    ? folderOfProject(options.source)
    : ownDirectory;
  const added = yield* addAbilities({
    ...options,
    directory,
    hasNamespaces: !options.isForProject,
    provided,
    ofSuco: findOfSuco(),
  });
  if (!options.isForProject) {
    return added;
  }
  const [first, ...others] = added.abilities;
  // No command for all of those of other people: it would invite to trust what nobody has read.
  const names =
    others.length === 0 || added.repository === OF_SUCO
      ? added.abilities.join(" ")
      : "<name>";
  return {
    ...added,
    next: `Read ${first === undefined || others.length > 0 ? "what you need" : first}, and what it imports, in ${directory}, and then run: suco trust ${names}`,
  };
});

/**
 * Trust abilities of this project, as their files are now. `checkIn` gets the
 * Git folder, if there is one, and where the abilities are in the project. It can refuse.
 */
export const trustProjectAbilities = Effect.fnUntraced(function* (
  names: ReadonlyArray<string>,
  checkIn: (repository: string | undefined, place: string) => CheckTrust,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const { root, ...abilities } = yield* projectAbilities;
  // Git knows a file only by its real place, and not by a link to it.
  const real = yield* fs
    .realPath(abilities.source)
    .pipe(Effect.orElseSucceed(() => abilities.source));
  const place = paths.relative(root, real).replaceAll("\\", "/");
  // Without a repository, both are the folder of the project.
  const repository = abilities.project === root ? undefined : abilities.project;
  const check = checkIn(repository, place);
  return yield* trustAbilities(abilities, names, provided, check);
});

/** Check the abilities of this project for others, and write their index. */
export const shareProjectAbilities = Effect.gen(function* () {
  const paths = yield* Path.Path;
  const { root: directory } = yield* projectOf(paths.resolve("."));
  return yield* shareAbilities({ directory, provided });
});

/** The abilities of the user, and then those of this project that they trust. */
const loaded = Effect.fnUntraced(function* (
  from: string | undefined,
  revisions?: Map<string, TrustedRevision>,
) {
  const fs = yield* FileSystem.FileSystem;
  // Without a home directory, the user has no abilities of their own.
  const own = yield* ownDirectory.pipe(Effect.orElseSucceed(() => ""));
  const folders = yield* foldersIn(own);
  // An ability of the project cannot have one of these names. One of Suco has no folder.
  const others = new Map<string, string | undefined>([
    ...folders.map(({ name, folder }) => [name, folder] as const),
    ...[...provided.names].map((name) => [name, undefined] as const),
  ]);
  const trusted = Effect.gen(function* () {
    if (from === undefined) {
      return [];
    }
    const project = yield* projectAbilitiesAt(from);
    // The home directory can be a project too.
    const isOwn = yield* fs.realPath(own).pipe(
      Effect.zipWith(fs.realPath(project.source), (a, b) => a === b),
      Effect.orElseSucceed(() => false),
    );
    if (isOwn) {
      return [];
    }
    if (revisions === undefined) {
      return yield* trustedFolders(project, others);
    }
    const snapshot = yield* snapshotTrustedFolders(project, others);
    for (const [name, revision] of snapshot.revisions) {
      revisions.set(name, revision);
    }
    return snapshot.folders;
  });
  return yield* loadAbilities(
    [
      ...folders,
      // Without a state directory, the user cannot have trusted any.
      ...(yield* trusted.pipe(Effect.orElseSucceed(() => []))),
    ],
    provided,
  );
});

/**
 * The abilities that come with Suco, those of the user, and those of this project that the user
 * trusts.
 */
export const catalogueFor = (
  from: string | undefined,
  revisions?: Map<string, TrustedRevision>,
) =>
  Layer.unwrap(
    loaded(from, revisions).pipe(
      Effect.map((others) => Catalogue.layer(ownAbilities, others)),
    ),
  );
export const catalogueLayer = catalogueFor(".");
