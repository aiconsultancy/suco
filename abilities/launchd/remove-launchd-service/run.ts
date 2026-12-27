import { Effect, FileSystem } from "effect";
import { orUnknown } from "../_launchd/errors.ts";
import { makeLaunchd } from "../_launchd/service.ts";
import { RemoveLaunchdService } from "./contract.ts";

export const RemoveLaunchdServiceImplementation =
  RemoveLaunchdService.implement(
    Effect.gen(function* () {
      const { find } = yield* makeLaunchd;
      const fs = yield* FileSystem.FileSystem;

      return Effect.fn(function* ({ label }) {
        const { file, isLoaded, old, unload } = yield* find(label);
        const removeFile = fs
          .remove(file, { force: true })
          .pipe(orUnknown(`${label} has stopped, but ${file} is still there`));
        yield* unload.pipe(Effect.andThen(removeFile), Effect.uninterruptible);
        return { changed: isLoaded || old !== undefined };
      });
    }),
  );
