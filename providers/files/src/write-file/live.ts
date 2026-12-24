import { Effect, FileSystem, Path } from "effect";
import { FileExists, FileNotWritten, WriteFile } from "./contract.ts";

export const WriteFileLive = WriteFile.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return ({ path, contents, overwrite }) => {
      const notWritten = (cause: {
        readonly reason: { readonly _tag: string };
      }) => FileNotWritten.make({ path, reason: cause.reason._tag });

      return fs
        .makeDirectory(paths.dirname(path), { recursive: true })
        .pipe(
          Effect.mapError(notWritten),
          Effect.andThen(
            fs
              .writeFileString(path, contents, { flag: overwrite ? "w" : "wx" })
              .pipe(
                Effect.mapError((cause) =>
                  cause.reason._tag === "AlreadyExists"
                    ? FileExists.make({ path })
                    : notWritten(cause),
                ),
              ),
          ),
          Effect.as({ path }),
        );
    };
  }),
);
