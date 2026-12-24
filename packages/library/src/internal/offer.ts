import { isBuiltin } from "node:module";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { AbilityName } from "suco";
import { isProvided, type Provided } from "./modules.ts";

/** Where a repository can have its abilities. The first that has any counts. */
export const PLACES = ["abilities", ".agents/abilities", "."];

class NotTypeScript extends Schema.TaggedError<NotTypeScript>()(
  "NotTypeScript",
  { message: Schema.String },
) {}

const isAbilityName = Schema.is(AbilityName);

export const isHelper = (name: string) =>
  name.startsWith("_") && isAbilityName(name.slice(1));

const CODE = /\.[cm]?[jt]s$/u;

/** What a file can import by a path. Bun also runs others, such as `x.tsx`. */
const IMPORTED = /\.(?:[cm]?[jt]s|jsonc?|toml|ya?ml|txt|md|csv|sql)$/u;

const transpiler = new Bun.Transpiler({ loader: "ts" });

/** Where an ability is, and the name that the user knows it by. */
export interface AbilityFolder {
  readonly name: string;
  readonly folder: string;
}

/** A folder with abilities, and their names. */
export interface Offer {
  readonly root: string;
  readonly names: ReadonlyArray<string>;
  readonly helpers: ReadonlyArray<string>;
}

/**
 * Whether `folder` is the folder of an ability, and not a namespace that has such
 * folders. If Suco cannot read it, it counts as an ability that does not work.
 */
export const hasCode = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readDirectory(folder).pipe(
    Effect.map((files) => files.some((file) => CODE.test(file))),
    Effect.orElseSucceed(() => true),
  );
});

/** The names in `directory`. One that is not there, or is a file, has none. */
export const entriesOf = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readDirectory(directory)
    .pipe(
      Effect.catch((error) =>
        (error.reason._tag === "NotFound" || error.reason._tag === "BadResource"
          ? Effect.void
          : Effect.logWarning(
              `Suco cannot read the abilities in ${directory}`,
              error.message,
            )
        ).pipe(Effect.as<Array<string>>([])),
      ),
    );
});
/** The abilities in `root`, which has one folder for each. */
export const offerOf = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const entries = yield* entriesOf(root);
  const folders = yield* Effect.filter(
    entries.filter((name) => isAbilityName(name) || isHelper(name)).toSorted(),
    (name) =>
      fs.stat(paths.join(root, name)).pipe(
        Effect.map(({ type }) => type === "Directory"),
        Effect.orElseSucceed(() => false),
      ),
  );
  const names = yield* Effect.filter(
    folders.filter((name) => !isHelper(name)),
    (name) =>
      Effect.all([
        fs.exists(paths.join(root, name, "contract.ts")),
        fs.exists(paths.join(root, name, "live.ts")),
      ]).pipe(
        Effect.map(([contract, live]) => contract && live),
        // It is there but cannot be read. Who needs it gets the reason later.
        Effect.orElseSucceed(() => true),
      ),
  );
  const offer: Offer = { root, names, helpers: folders.filter(isHelper) };
  return offer;
});

/** Find the folder of a repository that has abilities. */
export const findOffer = Effect.fnUntraced(function* (checkout: string) {
  const paths = yield* Path.Path;
  for (const place of PLACES) {
    const offer = yield* offerOf(paths.join(checkout, place));
    if (offer.names.length > 0) {
      return Option.some(offer);
    }
  }
  return Option.none();
});

/** A path in an import. Bun ignores what is after `?`, so `x.ts?/../y.ts` is not `y.ts`. */
const PATH = /^\.\.?\/[^?#%\\]*$/u;

/** For a folder, Bun reads its `package.json`, which can name a file anywhere else. */
const canImport = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const isFile = yield* fs.stat(path).pipe(
    Effect.map(({ type }) => type === "File"),
    Effect.orElseSucceed(() => false),
  );
  return isFile && IMPORTED.test(path);
});

/**
 * Read what the ability `name` in `root` imports, without running it. Returns the
 * names of the folders next to it that it needs, and what it must not import.
 */
export const importsOf = Effect.fnUntraced(function* (
  root: string,
  name: string,
  provided: Provided,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const files = yield* fs.readDirectory(paths.join(root, name), {
    recursive: true,
  });
  const needs = new Set<string>();
  const refused = new Set<string>();

  for (const file of files.filter((path) => CODE.test(path))) {
    const path = paths.join(root, name, file);
    if ((yield* fs.stat(path)).type !== "File") {
      continue;
    }
    const text = yield* fs.readFileString(path);
    const imports = yield* Effect.try({
      try: () => transpiler.scanImports(text),
      catch: () =>
        NotTypeScript.make({
          message: `${name}/${file} is not correct TypeScript`,
        }),
    });
    for (const { path: specifier } of imports) {
      const target = paths.resolve(paths.dirname(path), specifier);
      const isPath = PATH.test(specifier);
      const isAllowed = isPath
        ? yield* canImport(target)
        : isBuiltin(specifier) || isProvided(provided, specifier);
      if (!isAllowed) {
        refused.add(specifier);
      } else if (isPath) {
        const [folder = ""] = paths.relative(root, target).split(paths.sep);
        needs.add(folder);
      }
    }
  }
  needs.delete(name);
  return { needs, refused };
});
