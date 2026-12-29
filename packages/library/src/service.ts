import { Array, Effect, FileSystem, Option, Path, Schema } from "effect";
import { AbilityName, Namespace } from "suco";
import { INDEX_FILE, SharedAbility, SharedIndex, TOPIC } from "suco/sharing";
import { AbilitiesNotShared } from "./errors.ts";
import { checkOffered } from "./internal/add.ts";
import { loadFolders } from "./internal/load.ts";
import type { Provided } from "./internal/modules.ts";
import {
  type AbilityFolder,
  directoriesIn,
  findOffer,
  hasCode,
} from "./internal/offer.ts";

export { addAbilities, type OfSuco } from "./internal/add.ts";
export {
  type AddedService,
  addService,
  type DiscoveredService,
  listServices,
  type LoadedService,
  loadService,
  serviceDigest,
} from "./internal/services.ts";
export {
  type CheckTrust,
  type ProjectAbilities,
  type TrustedRevision,
  matchesTrustedRevision,
  snapshotTrustedFolders,
  trustAbilities,
  trustedFolders,
} from "./internal/trust.ts";

const encodeIndex = Schema.encodeEffect(
  Schema.fromJsonString(SharedIndex, { space: 2 }),
);

const isAbilityName = Schema.is(AbilityName);
const isNamespace = Schema.is(Namespace);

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
  provided: Provided,
) {
  if (folders.length === 0) {
    return [];
  }
  const results = yield* loadFolders(folders, provided);
  const [loaded, failures] = Array.separate(results.values());
  for (const { folder, reason } of failures) {
    yield* Effect.logWarning(`The ability in ${folder} is left out`, reason);
  }
  return loaded;
});

const LICENCE = /^(?:licen[cs]e|copying|unlicense)/iu;

/**
 * Check the abilities of the repository in `directory`, and write the index that
 * others search. This runs their code.
 */
export const shareAbilities = Effect.fnUntraced(function* (options: {
  readonly directory: string;
  readonly provided: Provided;
}) {
  const { directory, provided } = options;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const offer = yield* findOffer(directory);
  if (Option.isNone(offer)) {
    return yield* AbilitiesNotShared.make({
      problems: [
        `${directory} has no abilities in abilities/, in .agents/abilities/ or at its top`,
      ],
    });
  }
  const { root, names } = offer.value;
  const place = paths.relative(directory, root);
  const real = paths.join(yield* fs.realPath(directory), place);
  if ((yield* fs.realPath(root)) !== real) {
    return yield* AbilitiesNotShared.make({
      problems: [`${place} is a link, which Suco does not copy`],
    });
  }
  const folderOf = (name: string) => paths.join(root, name);
  const results = yield* loadFolders(
    names.map((name) => ({ name, folder: folderOf(name) })),
    provided,
  );

  const check = Effect.fnUntraced(
    function* (name: string) {
      yield* checkOffered(offer.value, name, provided);
      const { contract } = yield* Effect.fromNullishOr(
        results.get(folderOf(name)),
      ).pipe(Effect.orDie, Effect.flatMap(Effect.fromResult));
      return yield* Schema.decodeEffect(SharedAbility)({
        name,
        description: contract.description,
        effect: contract.effect,
        secrets: Object.keys(contract.secrets),
      });
    },
    (effect, name) =>
      effect.pipe(Effect.mapError(({ message }) => `${name}: ${message}`)),
  );
  const [abilities, problems] = yield* Effect.partition(names, check);
  const files = yield* fs.readDirectory(directory);
  const licences = yield* Effect.filter(
    files.filter((file) => LICENCE.test(file)),
    (file) =>
      fs.stat(paths.join(directory, file)).pipe(
        Effect.map(({ type }) => type === "File"),
        // It is a link that leads nowhere.
        Effect.orElseSucceed(() => false),
      ),
  );
  if (licences.length === 0) {
    problems.push(
      "The repository has no LICENSE file, so nobody else has the right to use it",
    );
  }
  if (problems.length > 0) {
    return yield* AbilitiesNotShared.make({ problems });
  }
  const index = paths.join(directory, INDEX_FILE);
  const json = yield* encodeIndex({ abilities });
  yield* fs.writeFileString(index, `${json}\n`);
  return {
    index,
    abilities: names,
    next: `Commit ${INDEX_FILE}, push it to GitHub, and give the repository the topic ${TOPIC} there. Do this again after you change a contract.`,
  };
});
