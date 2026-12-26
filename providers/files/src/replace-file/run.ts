import { Effect, FileSystem, Path } from "effect";
import { FileNotWritten } from "../write-file/contract.ts";
import { ReplaceFile } from "./contract.ts";

export const ReplaceFileImplementation = ReplaceFile.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return ({ path, contents }) =>
      fs.makeDirectory(paths.dirname(path), { recursive: true }).pipe(
        Effect.andThen(fs.writeFileString(path, contents)),
        Effect.mapError(({ reason }) =>
          FileNotWritten.make({ path, reason: reason._tag }),
        ),
        Effect.as({ path }),
      );
  }),
);
