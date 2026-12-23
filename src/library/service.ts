import { Array, Effect, FileSystem, Path, Predicate, Schema } from "effect";
import { AbilityName, isImplementation } from "../ability/index.ts";
import { AbilityNotLoaded } from "./errors.ts";
import {
  importFile,
  type Modules,
  provideModules,
} from "./internal/modules.ts";

export { addAbilities } from "./internal/add.ts";

const PATIENCE = "5 seconds";

const isAbilityName = Schema.is(AbilityName);

/** Get the ability that `folder` has in `live.ts`. */
const loadFolder = Effect.fnUntraced(function* (folder: string) {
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
  return ability;
});

/**
 * Load the abilities in `directory`, which has one folder for each. This runs
 * their code. A folder that fails is left out with a warning, so that it does
 * not stop the others.
 */
export const loadAbilities = Effect.fnUntraced(function* (
  directory: string,
  modules: Modules,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const names = yield* fs
    .readDirectory(directory)
    .pipe(Effect.orElseSucceed(() => []));
  const folders = yield* Effect.filter(
    names
      .filter((name) => isAbilityName(name))
      .toSorted()
      .map((name) => paths.join(directory, name)),
    (path) =>
      fs.stat(path).pipe(
        Effect.map(({ type }) => type === "Directory"),
        Effect.orElseSucceed(() => false),
      ),
  );
  if (!Array.isReadonlyArrayNonEmpty(folders)) {
    return [];
  }

  yield* provideModules(modules);
  const loaded = yield* Effect.forEach(folders, (folder) =>
    loadFolder(folder).pipe(
      Effect.map((ability) => [ability]),
      Effect.catchTag("AbilityNotLoaded", ({ reason }) =>
        Effect.logWarning(`The ability in ${folder} is left out`, reason).pipe(
          Effect.as([]),
        ),
      ),
    ),
  );
  return loaded.flat();
});
