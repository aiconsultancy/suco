import { Effect, FileSystem, Path, Ref, Schema } from "effect";
import { WriteFile } from "suco/files";
import { CreateAbility } from "./contract.ts";
import { abilityFiles } from "./templates.ts";

const quote = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

export const CreateAbilityLive = CreateAbility.live(
  Effect.gen(function* () {
    const writeFile = yield* WriteFile;
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return Effect.fn(function* ({ repository, provider, name, description }) {
      const literal = yield* quote(description).pipe(Effect.orDie);
      const { files, nextSteps } = abilityFiles(provider, name, literal);
      const created = yield* Ref.make<
        ReadonlyArray<{ readonly path: string; readonly contents: string }>
      >([]);
      // A file that no longer has our contents belongs to someone else.
      const removeCreated = Ref.get(created).pipe(
        Effect.flatMap(
          Effect.forEach((file) =>
            fs.readFile(file.path).pipe(
              Effect.filterOrFail((bytes) =>
                Buffer.from(file.contents).equals(bytes),
              ),
              Effect.andThen(fs.remove(file.path)),
              Effect.ignore,
            ),
          ),
        ),
      );

      yield* Effect.forEach(files, ({ path, contents }) =>
        writeFile({
          path: paths.join(repository, path),
          contents,
          overwrite: false,
        }).pipe(
          Effect.flatMap((file) =>
            Ref.update(created, (all) => [
              ...all,
              { path: file.path, contents },
            ]),
          ),
          Effect.uninterruptible,
        ),
      ).pipe(Effect.onError(() => removeCreated));
      return {
        files: (yield* Ref.get(created)).map(({ path }) => path),
        nextSteps,
      };
    });
  }),
);
