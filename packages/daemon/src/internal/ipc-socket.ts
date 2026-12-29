import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  type Stats,
  unlinkSync,
} from "node:fs";
import * as Net from "node:net";
import * as NodePath from "node:path";
import { type Duration, Effect, Option } from "effect";
import {
  IpcPathTooLong,
  IpcSocketInUse,
  IpcUnavailable,
  MAX_UNIX_SOCKET_PATH_BYTES,
} from "./ipc-schemas.ts";

export interface SocketIdentity {
  readonly dev: number;
  readonly ino: number;
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const codeOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

const currentUid = (): number | undefined =>
  typeof process.getuid === "function" ? process.getuid() : undefined;

const sameIdentity = (stats: Stats, expected: SocketIdentity): boolean =>
  stats.dev === expected.dev && stats.ino === expected.ino;

const NOT_FOUND = { _tag: "NotFound" } as const;

const lstatOption = (
  path: string,
  socketPath: string,
): Effect.Effect<Option.Option<Stats>, IpcUnavailable> =>
  Effect.try({
    try: () => Option.some(lstatSync(path)),
    catch: (error) =>
      codeOf(error) === "ENOENT"
        ? NOT_FOUND
        : IpcUnavailable.make({
            socketPath,
            reason: `Could not inspect path '${path}': ${messageOf(error)}`,
          }),
  }).pipe(Effect.catchTag("NotFound", () => Effect.succeedNone));

const unlinkIgnoreNotFound = (
  path: string,
  socketPath: string,
  label: string,
): Effect.Effect<void, IpcUnavailable> =>
  Effect.try({
    try: () => {
      unlinkSync(path);
    },
    catch: (error) =>
      codeOf(error) === "ENOENT"
        ? NOT_FOUND
        : IpcUnavailable.make({
            socketPath,
            reason: `Could not remove ${label}: ${messageOf(error)}`,
          }),
  }).pipe(Effect.catchTag("NotFound", () => Effect.void));

export const validateSocketPath = Effect.fnUntraced(function* (
  socketPath: string,
) {
  if (socketPath.length === 0) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: "Socket path must not be empty.",
    });
  }
  if (socketPath.includes("\0")) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: "Socket path must not contain NUL bytes.",
    });
  }
  const byteLength = Buffer.byteLength(socketPath, "utf8");
  if (byteLength > MAX_UNIX_SOCKET_PATH_BYTES) {
    return yield* IpcPathTooLong.make({
      socketPath,
      byteLength,
      maxBytes: MAX_UNIX_SOCKET_PATH_BYTES,
    });
  }
});

const assertPrivateDirectory = Effect.fnUntraced(function* (
  parentDir: string,
  stats: Stats,
  socketPath: string,
) {
  if (stats.isSymbolicLink()) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: `Socket directory '${parentDir}' must not be a symlink.`,
    });
  }
  if (!stats.isDirectory()) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: `Socket directory '${parentDir}' is not a directory.`,
    });
  }
  const uid = currentUid();
  if (uid !== undefined && stats.uid !== uid) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: `Socket directory '${parentDir}' is not owned by the current user.`,
    });
  }
  if ((stats.mode & 0o077) !== 0) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: `Socket directory '${parentDir}' permissions are too open; expected 0700 or stricter.`,
    });
  }
});

const assertPrivateSocketFile = Effect.fnUntraced(function* (
  stats: Stats,
  socketPath: string,
  requirePrivateMode: boolean,
) {
  if (stats.isSymbolicLink()) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: "Socket path must not be a symlink.",
    });
  }
  if (!stats.isSocket()) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: "Existing path is not a Unix socket.",
    });
  }
  const uid = currentUid();
  if (uid !== undefined && stats.uid !== uid) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: "Unix socket is not owned by the current user.",
    });
  }
  if (requirePrivateMode && (stats.mode & 0o077) !== 0) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason:
        "Unix socket permissions are too open; expected 0600 or stricter.",
    });
  }
});

/**
 * Validate an existing parent directory without ever modifying its permissions.
 * When `createIfMissing` is true, creates a missing directory with mode `0700`
 * and verifies the resulting directory before binding.
 */
const ensurePrivateDirectory = Effect.fnUntraced(function* (
  socketPath: string,
  createIfMissing: boolean,
) {
  const parentDir = NodePath.dirname(socketPath);
  const existing = yield* lstatOption(parentDir, socketPath);
  if (Option.isSome(existing)) {
    yield* assertPrivateDirectory(parentDir, existing.value, socketPath);
    return;
  }
  if (!createIfMissing) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: `Socket directory '${parentDir}' does not exist.`,
    });
  }
  yield* Effect.try({
    try: () => {
      mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    },
    catch: (error) =>
      IpcUnavailable.make({
        socketPath,
        reason: `Could not create socket directory: ${messageOf(error)}`,
      }),
  });
  const created = yield* lstatOption(parentDir, socketPath);
  if (Option.isNone(created)) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: `Socket directory '${parentDir}' disappeared after creation.`,
    });
  }
  yield* assertPrivateDirectory(parentDir, created.value, socketPath);
});

const probeUnixSocket = (socketPath: string, timeout: Duration.Input) =>
  Effect.callback<"alive" | "stale" | "missing" | "unknown">((resume) => {
    const conn = Net.createConnection({ path: socketPath });
    let settled = false;
    const finish = (state: "alive" | "stale" | "missing" | "unknown") => {
      if (settled) {
        return;
      }
      settled = true;
      conn.removeAllListeners();
      conn.destroy();
      resume(Effect.succeed(state));
    };
    conn.once("connect", () => finish("alive"));
    conn.once("error", (error) => {
      const code = codeOf(error);
      if (code === "ECONNREFUSED") {
        finish("stale");
        return;
      }
      if (code === "ENOENT") {
        finish("missing");
        return;
      }
      finish("unknown");
    });
    return Effect.sync(() => {
      if (!settled) {
        settled = true;
        conn.removeAllListeners();
        conn.destroy();
      }
    });
  }).pipe(
    Effect.timeoutOption(timeout),
    Effect.map(
      Option.getOrElse(
        (): "alive" | "stale" | "missing" | "unknown" => "unknown",
      ),
    ),
  );

const removeIfSameIdentity = Effect.fnUntraced(function* (
  socketPath: string,
  expected: SocketIdentity,
  failOnMismatch: boolean,
) {
  const current = yield* lstatOption(socketPath, socketPath);
  if (Option.isNone(current)) {
    return;
  }
  if (
    current.value.isSymbolicLink() ||
    !current.value.isSocket() ||
    !sameIdentity(current.value, expected)
  ) {
    if (failOnMismatch) {
      return yield* IpcUnavailable.make({
        socketPath,
        reason: "Socket path changed while preparing stale socket cleanup.",
      });
    }
    return;
  }
  yield* unlinkIgnoreNotFound(socketPath, socketPath, "stale socket");
});

export const prepareServerSocketPath = Effect.fnUntraced(function* (
  socketPath: string,
  probeTimeout: Duration.Input,
) {
  yield* ensurePrivateDirectory(socketPath, true);
  const existing = yield* lstatOption(socketPath, socketPath);
  if (Option.isNone(existing)) {
    return;
  }
  yield* assertPrivateSocketFile(existing.value, socketPath, false);
  const probe = yield* probeUnixSocket(socketPath, probeTimeout);
  if (probe === "alive") {
    return yield* IpcSocketInUse.make({ socketPath });
  }
  if (probe === "missing") {
    return;
  }
  if (probe === "unknown") {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: "Existing Unix socket could not be verified as stale.",
    });
  }
  yield* removeIfSameIdentity(
    socketPath,
    { dev: existing.value.dev, ino: existing.value.ino },
    true,
  );
});

export const validateClientSocket = Effect.fnUntraced(function* (
  socketPath: string,
) {
  yield* ensurePrivateDirectory(socketPath, false);
  const existing = yield* lstatOption(socketPath, socketPath);
  if (Option.isNone(existing)) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason: "Daemon socket does not exist.",
    });
  }
  yield* assertPrivateSocketFile(existing.value, socketPath, true);
});

export const makeStagingSocketPath = Effect.fnUntraced(function* (
  socketPath: string,
): Effect.fn.Return<string, IpcPathTooLong> {
  const parentDir = NodePath.dirname(socketPath);
  const stagingPath = NodePath.join(
    parentDir,
    `.s${randomBytes(4).toString("hex")}`,
  );
  const byteLength = Buffer.byteLength(stagingPath, "utf8");
  if (byteLength > MAX_UNIX_SOCKET_PATH_BYTES) {
    return yield* IpcPathTooLong.make({
      socketPath: stagingPath,
      byteLength,
      maxBytes: MAX_UNIX_SOCKET_PATH_BYTES,
    });
  }
  return stagingPath;
});

/**
 * Restrict the bound staging socket to `0600`, capture its inode identity,
 * atomically publish it to `socketPath` via hard link (failing with
 * `IpcSocketInUse` if another process won the race), and unlink the staging
 * path so `server.close()` can never unlink a later replacement at `socketPath`.
 */
export const publishBoundSocket = Effect.fnUntraced(function* (
  stagingPath: string,
  socketPath: string,
): Effect.fn.Return<SocketIdentity, IpcSocketInUse | IpcUnavailable> {
  yield* Effect.try({
    try: () => {
      chmodSync(stagingPath, 0o600);
    },
    catch: (error) =>
      IpcUnavailable.make({
        socketPath,
        reason: `Could not restrict socket permissions: ${messageOf(error)}`,
      }),
  });
  const identity = yield* captureSocketIdentity(stagingPath);
  yield* Effect.try({
    try: () => {
      linkSync(stagingPath, socketPath);
    },
    catch: (error) =>
      codeOf(error) === "EEXIST"
        ? IpcSocketInUse.make({ socketPath })
        : IpcUnavailable.make({
            socketPath,
            reason: `Could not publish Unix socket: ${messageOf(error)}`,
          }),
  });
  yield* unlinkIgnoreNotFound(stagingPath, socketPath, "staging socket");
  return identity;
});

export const captureSocketIdentity = Effect.fnUntraced(function* (
  socketPath: string,
): Effect.fn.Return<SocketIdentity, IpcUnavailable> {
  const stats = yield* lstatOption(socketPath, socketPath);
  if (Option.isNone(stats)) {
    return yield* IpcUnavailable.make({
      socketPath,
      reason:
        "Bound Unix socket disappeared before identity could be captured.",
    });
  }
  yield* assertPrivateSocketFile(stats.value, socketPath, false);
  return { dev: stats.value.dev, ino: stats.value.ino };
});

export const cleanupOwnedSocket = (
  socketPath: string,
  identity: SocketIdentity | undefined,
): Effect.Effect<void> =>
  identity === undefined
    ? Effect.void
    : removeIfSameIdentity(socketPath, identity, false).pipe(Effect.ignore);
