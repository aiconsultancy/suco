import { Buffer } from "node:buffer";
import * as BunSocket from "@effect/platform-bun/BunSocket";
import * as BunSocketServer from "@effect/platform-bun/BunSocketServer";
import {
  Cause,
  Duration,
  Effect,
  Option,
  Ref,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { Ndjson } from "effect/encoding";
import { Socket, type SocketServer } from "effect/socket";
import {
  DEFAULT_IPC_HANDLER_TIMEOUT,
  DEFAULT_IPC_PROBE_TIMEOUT,
  DEFAULT_IPC_READ_TIMEOUT,
  DEFAULT_IPC_TIMEOUT,
  IPC_STRICT,
  IpcProtocolError,
  IpcRequest,
  IpcResponse,
  IpcSocketInUse,
  IpcTimeout,
  IpcUnavailable,
  MAX_IPC_LINE_BYTES,
  type IpcClientOptions,
  type IpcError,
  type IpcHandler,
  type IpcServerOptions,
} from "./ipc-schemas.ts";
import {
  cleanupOwnedSocket,
  codeOf,
  makeStagingSocketPath,
  messageOf,
  prepareServerSocketPath,
  publishBoundSocket,
  type SocketIdentity,
  validateClientSocket,
  validateSocketPath,
} from "./ipc-socket.ts";

export * from "./ipc-schemas.ts";

const decodeRequest = Schema.decodeUnknownEffect(IpcRequest, IPC_STRICT);
const decodeResponse = Schema.decodeUnknownEffect(IpcResponse, IPC_STRICT);

const appendBytes = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  if (left.byteLength === 0) {
    return right;
  }
  const merged = new Uint8Array(left.byteLength + right.byteLength);
  merged.set(left, 0);
  merged.set(right, left.byteLength);
  return merged;
};

const toBytes = (chunk: Uint8Array | string): Uint8Array =>
  typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;

const lineTooLargeError = () =>
  new Ndjson.NdjsonError({
    kind: "Unpack",
    reason: "LineTooLarge",
    cause: new Error("IPC message exceeds maximum line size."),
  });

const decodeSingleNdjsonLine = (lineBytes: Uint8Array, maxLineBytes: number) =>
  Stream.make(lineBytes).pipe(
    Stream.pipeThroughChannel(
      Ndjson.decode({ ignoreEmptyLines: true, maxLineBytes }),
    ),
    Stream.runHead,
  );

const encodeNdjsonLine = <S extends Schema.Constraint>(
  schema: S,
  value: S["Type"],
) =>
  Stream.make(value).pipe(
    Stream.pipeThroughChannel(Ndjson.encodeSchema(schema)()),
    Stream.runCollect,
    Effect.map((chunks) => Buffer.concat(chunks)),
  );

const ndjsonErrorReason = (error: unknown): string => {
  if (Ndjson.isNdjsonError(error)) {
    if (error.reason === "LineTooLarge") {
      return "IPC message exceeds maximum line size.";
    }
    if (error.reason === "InvalidUtf8") {
      return "IPC message is not valid UTF-8.";
    }
    return "IPC message is not valid JSON.";
  }
  return messageOf(error);
};

interface LineStep {
  readonly buffered: Uint8Array;
  readonly line: Option.Option<Uint8Array>;
}

const consumeChunk = Effect.fnUntraced(function* (
  buffered: Uint8Array,
  rawChunk: Uint8Array | string,
  maxLineBytes: number,
): Effect.fn.Return<LineStep, Ndjson.NdjsonError> {
  const chunk = toBytes(rawChunk);
  const newlineIndex = chunk.indexOf(0x0a);
  if (newlineIndex === -1) {
    if (buffered.byteLength + chunk.byteLength > maxLineBytes) {
      return yield* lineTooLargeError();
    }
    return {
      buffered: appendBytes(buffered, chunk),
      line: Option.none(),
    };
  }
  if (buffered.byteLength + newlineIndex > maxLineBytes) {
    return yield* lineTooLargeError();
  }
  return {
    buffered: new Uint8Array(0),
    line: Option.some(
      appendBytes(buffered, chunk.subarray(0, newlineIndex + 1)),
    ),
  };
});

/**
 * Read the first non-empty NDJSON line from an already-acquired `Socket.Reader`
 * without closing the reader scope before the caller writes its response.
 */
const readFirstNdjson = Effect.fnUntraced(function* (
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- Socket.Reader is the Effect 4 socket contract.
  pull: Socket.Reader["pull"],
  maxLineBytes: number,
) {
  let buffered: Uint8Array = new Uint8Array(0);
  while (true) {
    const batch = yield* pull.pipe(
      Effect.asSome,
      Effect.catchReason(
        "SocketError",
        "SocketCloseError",
        () => Effect.succeedNone,
      ),
    );
    if (Option.isNone(batch)) {
      if (buffered.byteLength === 0) {
        return Option.none();
      }
      return yield* decodeSingleNdjsonLine(buffered, maxLineBytes);
    }

    for (const rawChunk of batch.value) {
      const step = yield* consumeChunk(buffered, rawChunk, maxLineBytes);
      buffered = step.buffered;
      if (Option.isNone(step.line)) {
        continue;
      }
      const decoded = yield* decodeSingleNdjsonLine(
        step.line.value,
        maxLineBytes,
      );
      if (Option.isSome(decoded)) {
        return decoded;
      }
    }
  }
});

const writeResponse = (
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- Socket.Writer is the Effect 4 socket contract.
  writer: Socket.Writer,
  response: IpcResponse,
): Effect.Effect<void> =>
  encodeNdjsonLine(IpcResponse, response).pipe(
    Effect.flatMap((bytes) => writer.write(bytes)),
    Effect.ignore,
  );

const handleConnection = (
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- Socket.Socket is the Effect 4 socket contract.
  socket: Socket.Socket,
  options: {
    readonly handler: IpcHandler;
    readonly readTimeout: Duration.Input;
    readonly handlerTimeout: Duration.Input;
    readonly maxLineBytes: number;
  },
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { pull } = yield* socket.reader;
    const writer = yield* socket.writer;

    const rawOption = yield* readFirstNdjson(pull, options.maxLineBytes).pipe(
      Effect.timeoutOption(options.readTimeout),
      Effect.map(Option.flatten),
      Effect.matchCauseEffect({
        onFailure: (cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.failCause(cause);
          }
          const failure = cause.pipe(
            Cause.findErrorOption,
            Option.getOrUndefined,
          );
          return writeResponse(writer, {
            ok: false,
            error: {
              code: "invalid_request",
              message: ndjsonErrorReason(failure ?? cause.pipe(Cause.pretty)),
            },
          }).pipe(Effect.as(Option.none()));
        },
        onSuccess: (maybeValue) => Effect.succeed(maybeValue),
      }),
    );

    if (Option.isNone(rawOption)) {
      return;
    }

    const requestOption = yield* decodeRequest(rawOption.value).pipe(
      Effect.asSome,
      Effect.catch((error) =>
        writeResponse(writer, {
          ok: false,
          error: {
            code: "invalid_request",
            message: messageOf(error),
          },
        }).pipe(Effect.as(Option.none())),
      ),
    );
    if (Option.isNone(requestOption)) {
      return;
    }

    const response = yield* options.handler(requestOption.value).pipe(
      Effect.timeoutOption(options.handlerTimeout),
      Effect.map((maybeResult): IpcResponse =>
        Option.isSome(maybeResult)
          ? { ok: true, result: maybeResult.value }
          : {
              ok: false,
              error: {
                code: "timeout",
                message: "Daemon control request timed out.",
              },
            },
      ),
      Effect.catch((error): Effect.Effect<IpcResponse> =>
        Effect.succeed({ ok: false, error }),
      ),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (): Effect.Effect<IpcResponse> =>
          Effect.succeed({
            ok: false,
            error: {
              code: "internal_error",
              message: "Internal daemon error.",
            },
          }),
      ),
    );

    yield* writeResponse(writer, response);
  }).pipe(
    Effect.scoped,
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      () => Effect.void,
    ),
    Effect.ignore,
  );

/**
 * Bind a private (`0700` dir, `0600` socket) Unix domain socket server inside
 * the current `Scope`, never chmodding an existing parent directory, guarding
 * against live daemons, and unlinking only the socket inode it created.
 */
export const startIpcServer = Effect.fnUntraced(function* (
  options: IpcServerOptions,
): Effect.fn.Return<
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- SocketServer is required by delivery.md section 7.
  SocketServer.SocketServer["Service"],
  IpcError,
  Scope.Scope
> {
  const {
    socketPath,
    handler,
    readTimeout = DEFAULT_IPC_READ_TIMEOUT,
    handlerTimeout = DEFAULT_IPC_HANDLER_TIMEOUT,
    probeTimeout = DEFAULT_IPC_PROBE_TIMEOUT,
    maxLineBytes = MAX_IPC_LINE_BYTES,
  } = options;

  yield* validateSocketPath(socketPath);
  yield* prepareServerSocketPath(socketPath, probeTimeout);
  const stagingPath = yield* makeStagingSocketPath(socketPath);

  const ownedIdentity = yield* Ref.make<SocketIdentity | undefined>(undefined);
  // Register before `BunSocketServer.make` so LIFO scope finalization closes
  // the listener first and unlinks only the socket inode we published.
  yield* Effect.addFinalizer(() =>
    Ref.get(ownedIdentity).pipe(
      Effect.flatMap((identity) => cleanupOwnedSocket(socketPath, identity)),
    ),
  );

  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- BunSocketServer is required by delivery.md section 7.
  const server = yield* BunSocketServer.make({ path: stagingPath }).pipe(
    Effect.mapError((error) => {
      const cause = error.reason.cause;
      if (codeOf(cause) === "EADDRINUSE") {
        return IpcSocketInUse.make({ socketPath });
      }
      return IpcUnavailable.make({
        socketPath,
        reason: `Could not bind Unix socket: ${messageOf(cause)}`,
      });
    }),
  );

  const identity = yield* publishBoundSocket(stagingPath, socketPath);
  yield* Ref.set(ownedIdentity, identity);

  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- SocketServer is required by delivery.md section 7.
  const run: SocketServer.SocketServer["Service"]["run"] = (connHandler) =>
    server.run(connHandler);

  yield* run((socket) =>
    handleConnection(socket, {
      handler,
      readTimeout,
      handlerTimeout,
      maxLineBytes,
    }),
  ).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      () => Effect.void,
    ),
    Effect.forkScoped,
  );

  return server;
});

/**
 * Send one Schema-validated NDJSON control request over a validated private
 * Unix domain socket with a bounded timeout and strict response decoding.
 */
export const sendIpcRequest = Effect.fnUntraced(function* (
  request: IpcRequest,
  options: IpcClientOptions,
): Effect.fn.Return<IpcResponse, IpcError> {
  const {
    socketPath,
    timeout = DEFAULT_IPC_TIMEOUT,
    maxLineBytes = MAX_IPC_LINE_BYTES,
  } = options;
  const timeoutDuration = Duration.fromInputUnsafe(timeout);

  yield* validateSocketPath(socketPath);
  yield* validateClientSocket(socketPath);

  const encoded = yield* encodeNdjsonLine(IpcRequest, request).pipe(
    Effect.mapError((error) =>
      IpcProtocolError.make({
        reason: `Could not encode IPC request: ${ndjsonErrorReason(error)}`,
      }),
    ),
  );

  const rawOption = yield* Effect.gen(function* () {
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- BunSocket is required by delivery.md section 7.
    const socket = yield* BunSocket.makeNet({
      path: socketPath,
      openTimeout: timeoutDuration,
    });
    const { pull } = yield* socket.reader;
    const writer = yield* socket.writer;
    yield* writer.write(encoded);
    return yield* readFirstNdjson(pull, maxLineBytes);
  }).pipe(
    Effect.scoped,
    Effect.mapError((error): IpcError => {
      // oxlint-disable-next-line effecttsgo/unstable-api-usage -- Socket.isSocketError is the Effect 4 socket contract.
      if (Socket.isSocketError(error)) {
        return IpcUnavailable.make({
          socketPath,
          reason: error.message,
        });
      }
      return IpcProtocolError.make({
        reason: ndjsonErrorReason(error),
      });
    }),
    Effect.timeoutOrElse({
      duration: timeoutDuration,
      orElse: () =>
        Effect.fail(
          IpcTimeout.make({
            socketPath,
            operation: request.type,
            timeoutMs: Duration.toMillis(timeoutDuration),
          }),
        ),
    }),
  );

  if (Option.isNone(rawOption)) {
    return yield* IpcProtocolError.make({
      reason: "Daemon closed the connection without sending a response.",
    });
  }

  return yield* decodeResponse(rawOption.value).pipe(
    Effect.mapError((error) =>
      IpcProtocolError.make({
        reason: `Invalid IPC response: ${messageOf(error)}`,
      }),
    ),
  );
});
