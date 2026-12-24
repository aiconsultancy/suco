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

/**
 * The copies that are still the same as in the project. There is a warning for each
 * other ability. If its name `isTaken`, trust does not help.
 */
export const trustedFolders = Effect.fnUntraced(function* (
  { source, directory }: ProjectAbilities,
  isTaken: (name: string) => boolean,
) {
  const paths = yield* Path.Path;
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
    return Effect.gen(function* () {
      // Without a copy, this reads no files of the project.
      const { digest } = yield* readOrigin(copy);
      return (
        digest === (yield* digestOf(copy)) &&
        digest === (yield* digestOf(theirs))
      );
    }).pipe(
      Effect.orElseSucceed(() => false),
      Effect.flatMap((isTrusted) =>
        isTrusted
          ? Effect.succeedSome({ name, folder: copy })
          : // The project chooses this path, which can have line breaks.
            quote(theirs).pipe(
              Effect.orDie,
              Effect.flatMap((path) =>
                leaveOut(`Read ${path}, then run: suco trust ${name}`),
              ),
            ),
      ),
    );
  });
  return folders.flatMap(Option.toArray);
});
