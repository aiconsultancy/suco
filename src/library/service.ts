import { Array, Effect, FileSystem, Path, Predicate, Schema } from "effect";
import { AbilityName, isImplementation, Namespace } from "../ability/index.ts";
import { AbilityNotLoaded } from "./errors.ts";
import {
  importFile,
  type Modules,
  provideModules,
} from "./internal/modules.ts";
import { type AbilityFolder, hasCode } from "./internal/offer.ts";

export { addAbilities } from "./internal/add.ts";
export {
  type ProjectAbilities,
  trustAbilities,
  trustedFolders,
} from "./internal/trust.ts";

const PATIENCE = "5 seconds";

const isAbilityName = Schema.is(AbilityName);
const isNamespace = Schema.is(Namespace);

/** Get the ability that `folder` has in `live.ts`, with the name of the user. */
const loadFolder = Effect.fnUntraced(function* ({
  name,
  folder,
}: AbilityFolder) {
  const paths = yield* Path.Path;
  const failed = (reason: string) => AbilityNotLoaded.make({ folder, reason });

  const exported = yield* importFile(
    paths.join(folder, "live.ts"),
    failed,
  ).pipe(
    Effect.timeoutOrElse({
      duration: PATIENCE,
      orElse: () => failed(`live.ts did not load in ${PATIENCE}`),
    }),
  );
  const [ability, ...others] = Predicate.isObject(exported)
    ? Object.values(exported).filter(isImplementation)
    : [];
  if (ability === undefined || others.length > 0) {
    return yield* failed("live.ts must export one ability, made with `live`");
  }
  if (ability.contract.name !== paths.basename(folder)) {
    return yield* failed(
      `Its folder must have the name of the ability, ${ability.contract.name}`,
    );
  }
  return ability.withName(name);
});

/** The folders in `directory` whose name `is` right. */
const directoriesIn = Effect.fnUntraced(function* (
  directory: string,
  is: (name: string) => boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const names = yield* fs
    .readDirectory(directory)
    .pipe(Effect.orElseSucceed(() => []));
  return yield* Effect.filter(
    names
      .filter((name) => is(name))
      .toSorted()
      .map((name): AbilityFolder => ({
        name,
        folder: paths.join(directory, name),
      })),
    ({ folder }) =>
      fs.stat(folder).pipe(
        Effect.map(({ type }) => type === "Directory"),
        Effect.orElseSucceed(() => false),
      ),
  );
});

/** The abilities in `directory`, and those in its namespaces. */
export const foldersIn = Effect.fnUntraced(function* (directory: string) {
  const all = yield* Effect.forEach(
    yield* directoriesIn(directory, isNamespace),
    Effect.fnUntraced(function* ({ name: namespace, folder }) {
      if (yield* hasCode(folder)) {
        return isAbilityName(namespace) ? [{ name: namespace, folder }] : [];
      }
      const abilities = yield* directoriesIn(folder, isAbilityName);
      return abilities.map((ability) => ({
        ...ability,
        name: `${namespace}/${ability.name}`,
      }));
    }),
  );
  return all.flat();
});

/**
 * Load the ability in each of `folders`. This runs their code. A folder that
 * fails is left out with a warning, so that it does not stop the others.
 */
export const loadAbilities = Effect.fnUntraced(function* (
  folders: ReadonlyArray<AbilityFolder>,
  modules: Modules,
) {
  if (!Array.isReadonlyArrayNonEmpty(folders)) {
    return [];
  }
  yield* provideModules(modules);
  const loaded = yield* Effect.forEach(folders, (item) =>
    loadFolder(item).pipe(
      Effect.map((ability) => [ability]),
      Effect.catchTag("AbilityNotLoaded", ({ reason }) =>
        Effect.logWarning(
          `The ability in ${item.folder} is left out`,
          reason,
        ).pipe(Effect.as([])),
      ),
    ),
  );
  return loaded.flat();
});
