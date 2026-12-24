import { Effect, Exit, FileSystem, Path, Schema } from "effect";
import { WriteFile } from "suco/files";
import { CreateAbility } from "./contract.ts";
import { projectFiles, providerFiles } from "./templates.ts";

const quote = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

export const CreateAbilityLive = CreateAbility.live(
  Effect.gen(function* () {
    const writeFile = yield* WriteFile;
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return Effect.fn(function* ({ repository, provider, name, description }) {
      const literal = yield* quote(description).pipe(Effect.orDie);
      const { files, nextSteps } =
        provider === undefined
          ? projectFiles(name, literal)
          : providerFiles(provider, name, literal);
      const created = yield* Effect.forEach(files, ({ path, contents }) =>
        Effect.acquireRelease(
          writeFile({
            path: paths.join(repository, path),
            contents,
            overwrite: false,
          }),
          (file, exit) =>
            Exit.isSuccess(exit)
              ? Effect.void
              : // A file that no longer has our contents belongs to someone else.
                fs.readFile(file.path).pipe(
                  Effect.filterOrFail((bytes) =>
                    Buffer.from(contents).equals(bytes),
                  ),
                  Effect.andThen(fs.remove(file.path)),
                  Effect.ignore,
                ),
        ),
      ).pipe(Effect.scoped);
      return { files: created.map(({ path }) => path), nextSteps };
    });
  }),
);
