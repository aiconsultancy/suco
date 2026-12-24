import { Effect, Option, Path, Schema } from "effect";
import { copyAbilities } from "./add.ts";
import type { Provided } from "./modules.ts";
import { type AbilityFolder, offerOf } from "./offer.ts";
import { digestOf, readOrigin } from "./origin.ts";

/**
 * The abilities of a project are in the folder `source`, which everybody can
 * change who works on the project. Suco runs only its own copy of them, in
 * `directory`, which it makes when the user trusts them.
 */
export interface ProjectAbilities {
  /** The same for all worktrees of a repository. */
  readonly project: string;
  readonly source: string;
  readonly directory: string;
}

const quote = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

/** Trust the files that the abilities `names` have now, and those they use. */
export const trustAbilities = Effect.fnUntraced(function* (
  { project, source, directory }: ProjectAbilities,
  names: ReadonlyArray<string>,
  provided: Provided,
) {
  return yield* copyAbilities({
    offer: yield* offerOf(source),
    names,
    directory,
    provided,
    origin: { repository: project },
    isSucos: true,
  });
});

/** Whether the copies of `name` and of all that it imports are the same as in the project. */
const isCurrent = Effect.fnUntraced(function* (
  { source, directory }: ProjectAbilities,
  name: string,
) {
  const paths = yield* Path.Path;
  // This grows while the loop reads it.
  const folders = new Set([name]);
  for (const folder of folders) {
    const copy = paths.join(directory, folder);
    // Without a copy, this reads no files of the project.
    const { digest, needs = [] } = yield* readOrigin(copy);
    if (
      digest !== (yield* digestOf(copy)) ||
      digest !== (yield* digestOf(paths.join(source, folder)))
    ) {
      return false;
    }
    for (const needed of needs) {
      folders.add(needed);
    }
  }
  return true;
});

/**
 * The copies that are still the same as in the project. There is a warning for each
 * other ability. If its name `isTaken`, trust does not help.
 */
export const trustedFolders = Effect.fnUntraced(function* (
  abilities: ProjectAbilities,
  isTaken: (name: string) => boolean,
) {
  const paths = yield* Path.Path;
  const { source, directory } = abilities;
  const { names } = yield* offerOf(source);
  const folders = yield* Effect.forEach(names, (name) => {
    const theirs = paths.join(source, name);
    const copy = paths.join(directory, name);
    const leaveOut = (reason: string) =>
      Effect.logWarning(
        `The ability ${name} of this project is left out`,
        reason,
      ).pipe(Effect.as(Option.none<AbilityFolder>()));
    if (isTaken(name)) {
      return leaveOut("Another ability has this name");
    }
    return isCurrent(abilities, name).pipe(
      Effect.orElseSucceed(() => false),
      Effect.flatMap((isTrusted) =>
        isTrusted
          ? Effect.succeedSome({ name, folder: copy })
          : // The project chooses this path, which can have line breaks.
            quote(theirs).pipe(
              Effect.orDie,
              Effect.flatMap((path) =>
                leaveOut(
                  `Read ${path} and what it imports, then run: suco trust ${name}`,
                ),
              ),
            ),
      ),
    );
  });
  return folders.flatMap(Option.toArray);
});
