import { makePlatform } from "@alchemy.run/domain/DurableObjects";
import { Effect, FileSystem, Layer, Option, Path, Scope } from "effect";
import { StorageUnavailable } from "./errors.ts";
import {
  isDatabaseFailed,
  openDatabase,
  takeTurns,
} from "./internal/database.ts";
import { hostObjects } from "./internal/host.ts";

export interface LocalStorage {
  /** An absolute path. It is created if it does not exist. */
  readonly directory: string;
  /** The files are `<name>-<number>.sqlite`. */
  readonly name: string;
  /** Start again in a new file if the latest one is larger, and not in use. */
  readonly maxBytes: number;
}

/** Create the file, if it does not exist, for this user only. */
const PRIVATE = { flag: "a", mode: 0o600 } as const;

/** SQLite removes its `-shm` file when the last process closes the database. */
const isInUse = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* openDatabase(file).pipe(Effect.andThen(({ close }) => close));
  return yield* fs.exists(`${file}-shm`);
});

/**
 * The file to use. All processes share one file, so a new one starts only when
 * no process has the latest one open. The one before it is kept.
 */
const chooseFile = Effect.fnUntraced(function* ({
  directory,
  name,
  maxBytes,
}: LocalStorage) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const pattern = new RegExp(`^${name}-(\\d+)\\.sqlite(-wal|-shm)?$`, "u");
  const numberOf = (file: string) => Number(pattern.exec(file)?.[1] ?? 0);
  const fileOf = (number: number) =>
    paths.join(directory, `${name}-${String(number)}.sqlite`);

  const files = (yield* fs.readDirectory(directory)).filter(
    (file) => numberOf(file) > 0,
  );
  const latest = Math.max(1, ...files.map(numberOf));
  const size = yield* fs.stat(fileOf(latest)).pipe(
    Effect.map((info) => Number(info.size)),
    Effect.orElseSucceed(() => 0),
  );
  const current =
    size > maxBytes && !(yield* isInUse(fileOf(latest))) ? latest + 1 : latest;
  yield* Effect.forEach(
    files.filter((file) => numberOf(file) < current - 1),
    (file) => fs.remove(paths.join(directory, file)).pipe(Effect.ignore),
    { discard: true },
  );
  // SQLite gives its other files the mode of this one.
  yield* fs.writeFileString(fileOf(current), "", PRIVATE);
  return fileOf(current);
});

/**
 * Host Domain models in this process and keep their data in a local SQLite
 * file, which other processes can use at the same time.
 */
export const localPlatformLayer = (options: LocalStorage) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const { directory, name } = options;
      yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
      const lock = paths.join(directory, `${name}.lock`);
      yield* fs.writeFileString(lock, "", PRIVATE).pipe(Effect.ignore);
      const inTurn = yield* takeTurns(lock);
      // The database stays open after the turn, until this layer closes.
      const scope = yield* Effect.scope;
      const database = yield* chooseFile(options).pipe(
        Effect.flatMap((file) =>
          Effect.acquireRelease(openDatabase(file), ({ close }) => close),
        ),
        Scope.provide(scope),
        inTurn,
      );
      const host = yield* hostObjects(database);
      return makePlatform({
        ...host,
        // Domain keeps some of this work in memory only. If two processes do it
        // together, an event can stay out of its view for ever.
        begin: <E>(preparation: Effect.Effect<void, E>) =>
          inTurn(host.begin(preparation)),
      });
    }).pipe(
      Effect.mapError((cause) =>
        StorageUnavailable.make({
          directory: options.directory,
          reason: cause.message,
        }),
      ),
    ),
  );

/**
 * JSON values in the SQLite file `<name>.sqlite`, by `group` and key. Other
 * processes can use the same file. It is open only during an operation.
 */
export const localValues = <Err>({
  directory,
  name,
  group,
  unavailable,
}: {
  /** An absolute path. It is created if it does not exist. */
  readonly directory: string;
  readonly name: string;
  readonly group: string;
  readonly unavailable: (reason: string) => Err;
}) => {
  const values = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const file = paths.join(directory, `${name}.sqlite`);
    yield* fs.writeFileString(file, "", PRIVATE);
    const { storageOf } = yield* Effect.acquireRelease(
      openDatabase(file),
      ({ close }) => close,
    );
    return storageOf(group);
  }).pipe(Effect.mapError((cause) => unavailable(cause.message)));
  // Storage dies if the file fails, because Domain cannot handle that.
  const recover = Effect.catchDefect((defect: unknown) =>
    isDatabaseFailed(defect)
      ? Effect.fail(unavailable(defect.message))
      : Effect.die(defect),
  );

  return {
    read: (key: string) =>
      values.pipe(
        Effect.flatMap((storage) => storage.get<unknown>(key)),
        Effect.map(Option.fromUndefinedOr),
        recover,
        Effect.scoped,
      ),
    /** `change` gets the value, and returns a result with the new value. */
    modify: <A, E>(
      key: string,
      change: (
        stored: Option.Option<unknown>,
      ) => Effect.Effect<readonly [A, Option.Option<unknown>], E>,
    ) =>
      values.pipe(
        Effect.flatMap((storage) =>
          storage.transaction(
            Effect.gen(function* () {
              const stored = yield* storage.get<unknown>(key);
              const [result, next] = yield* change(
                Option.fromUndefinedOr(stored),
              );
              yield* Option.match(next, {
                onNone: () => Effect.asVoid(storage.delete(key)),
                onSome: (value) => storage.put(key, value),
              });
              return result;
            }),
          ),
        ),
        recover,
        Effect.scoped,
      ),
  };
};
