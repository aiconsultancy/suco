import { ConfigProvider, Effect, FileSystem, Path } from "effect";
import { UserDirectories } from "effect/persistence";

/** The rights of a group and of others. Windows has other rules for this. */
const OTHERS = 0o077;
const ON_WINDOWS = process.platform === "win32";

const NONE = ConfigProvider.fromUnknown({});

const readFrom = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const path = paths.join(directory, "secrets.env");
  if (!(yield* fs.exists(path))) {
    return NONE;
  }
  const { mode } = yield* fs.stat(path);
  if (!ON_WINDOWS && (mode & OTHERS) !== 0) {
    yield* Effect.logWarning(
      `Other users can read ${path}. To prevent this, run \`chmod 600\` on it.`,
    );
  }
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the Effect version is pinned
  return yield* ConfigProvider.fromDotEnv({ path });
});

/**
 * Add the secrets that the user keeps in a file. An agent that is not started from
 * a shell does not have the variables of that shell. A variable counts before the
 * file.
 */
export const secretsLayer = ConfigProvider.layerAdd(
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the directories of each OS, and the Effect version is pinned
  UserDirectories.make()
    .config("suco")
    .pipe(
      Effect.matchEffect({
        // Without a home directory, the user has no such file.
        onFailure: () => Effect.succeed(NONE),
        onSuccess: (directory) =>
          readFrom(directory).pipe(
            Effect.catch(({ message }) =>
              Effect.logWarning(
                "The file with secrets is not used",
                message,
              ).pipe(Effect.as(NONE)),
            ),
          ),
      }),
    ),
);
