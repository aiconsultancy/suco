import { isBuiltin } from "node:module";
import { Array, Effect, FileSystem, Option, Path, Schema } from "effect";
import { AbilityName } from "../../ability/index.ts";

/** Where a repository can have its abilities. The first that has any counts. */
const PLACES = ["abilities", ".agents/abilities", "."];

class NotTypeScript extends Schema.TaggedError<NotTypeScript>()(
  "NotTypeScript",
  { message: Schema.String },
) {}

const isAbilityName = Schema.is(AbilityName);

const CODE = /\.[cm]?[jt]s$/u;

const transpiler = new Bun.Transpiler({ loader: "ts" });

/** Find the folder of a repository that has abilities, and their names. */
export const findAbilities = Effect.fnUntraced(function* (checkout: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const isAbility = (folder: string) =>
    Effect.all([
      fs.exists(paths.join(folder, "contract.ts")),
      fs.exists(paths.join(folder, "live.ts")),
    ]).pipe(Effect.map(([contract, live]) => contract && live));

  for (const place of PLACES) {
    const root = paths.join(checkout, place);
    const entries = yield* fs
      .readDirectory(root)
      .pipe(Effect.orElseSucceed(() => []));
    const names = yield* Effect.filter(
      entries.filter((name) => isAbilityName(name)).toSorted(),
      (name) => isAbility(paths.join(root, name)),
    );
    if (Array.isReadonlyArrayNonEmpty(names)) {
      return Option.some({ root, names });
    }
  }
  return Option.none();
});

/**
 * Read what the ability `name` in `root` imports, without running it. Returns the
 * names of the folders next to it that it needs, and what it must not import.
 */
export const importsOf = Effect.fnUntraced(function* (
  root: string,
  name: string,
  isProvided: (specifier: string) => boolean,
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
      if (/^\.\.?\//u.test(specifier)) {
        const target = paths.resolve(paths.dirname(path), specifier);
        const [folder = ""] = paths.relative(root, target).split(paths.sep);
        needs.add(folder);
      } else if (!isBuiltin(specifier) && !isProvided(specifier)) {
        refused.add(specifier);
      }
    }
  }
  needs.delete(name);
  return { needs, refused };
});
