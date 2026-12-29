import type { Duration, Effect } from "effect";
import { Schema } from "effect";

/** Default timeout for client IPC calls. */
export const DEFAULT_IPC_TIMEOUT: Duration.Input = "5 seconds";
/** Default timeout for reading a single request line from an accepted client. */
export const DEFAULT_IPC_READ_TIMEOUT: Duration.Input = "5 seconds";
/** Default timeout for executing a daemon control handler. */
export const DEFAULT_IPC_HANDLER_TIMEOUT: Duration.Input = "30 seconds";
/** Default timeout for probing whether an existing socket file has a live daemon. */
export const DEFAULT_IPC_PROBE_TIMEOUT: Duration.Input = "1 second";
/** Maximum UTF-8 bytes allowed for one NDJSON line (excluding newline). */
export const MAX_IPC_LINE_BYTES = 1_048_576;
/** Safe Unix socket path byte limit across Linux and macOS (`sun_path` is 104 bytes incl. NUL on macOS). */
export const MAX_UNIX_SOCKET_PATH_BYTES = 103;

export const IPC_STRICT = { onExcessProperty: "error", errors: "all" } as const;

export const IpcServiceState = Schema.Literals([
  "starting",
  "ready",
  "failed",
  "stopping",
  "stopped",
]);
export type IpcServiceState = typeof IpcServiceState.Type;

export const IpcServiceStatus = Schema.Struct({
  name: Schema.NonEmptyString,
  type: Schema.NonEmptyString,
  state: IpcServiceState,
  reason: Schema.NullOr(Schema.String),
});
export type IpcServiceStatus = typeof IpcServiceStatus.Type;

export const IpcActiveRun = Schema.Struct({
  runId: Schema.NonEmptyString,
  startedAt: Schema.NonEmptyString,
  service: Schema.NonEmptyString,
  trigger: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
});
export type IpcActiveRun = typeof IpcActiveRun.Type;

export const IpcCancelOutcome = Schema.Literals([
  "cancelled",
  "not_found",
  "already_finished",
]);
export type IpcCancelOutcome = typeof IpcCancelOutcome.Type;

export const IpcRequest = Schema.Union([
  Schema.Struct({ type: Schema.Literal("status") }),
  Schema.Struct({ type: Schema.Literal("runs") }),
  Schema.Struct({
    type: Schema.Literal("cancel"),
    runId: Schema.NonEmptyString,
  }),
  Schema.Struct({ type: Schema.Literal("reload") }),
  Schema.Struct({ type: Schema.Literal("stop") }),
]);
export type IpcRequest = typeof IpcRequest.Type;

export const IpcResult = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("status"),
    pid: Schema.Int,
    startedAt: Schema.NonEmptyString,
    services: Schema.Array(IpcServiceStatus),
    activeRuns: Schema.Array(IpcActiveRun),
  }),
  Schema.Struct({
    type: Schema.Literal("runs"),
    runs: Schema.Array(IpcActiveRun),
  }),
  Schema.Struct({
    type: Schema.Literal("cancel"),
    runId: Schema.NonEmptyString,
    status: IpcCancelOutcome,
    reason: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  }),
  Schema.Struct({
    type: Schema.Literal("reload"),
    reloaded: Schema.Literal(true),
    generation: Schema.Int,
  }),
  Schema.Struct({
    type: Schema.Literal("stop"),
    stopped: Schema.Boolean,
    timedOut: Schema.Boolean,
    reason: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  }),
]);
export type IpcResult = typeof IpcResult.Type;

export const IpcErrorBody = Schema.Struct({
  code: Schema.NonEmptyString,
  message: Schema.String,
});
export type IpcErrorBody = typeof IpcErrorBody.Type;

export const IpcResponse = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    result: IpcResult,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    error: IpcErrorBody,
  }),
]);
export type IpcResponse = typeof IpcResponse.Type;

export class IpcPathTooLong extends Schema.TaggedError<IpcPathTooLong>()(
  "IpcPathTooLong",
  {
    socketPath: Schema.String,
    byteLength: Schema.Int,
    maxBytes: Schema.Int,
  },
) {}

export class IpcSocketInUse extends Schema.TaggedError<IpcSocketInUse>()(
  "IpcSocketInUse",
  {
    socketPath: Schema.String,
  },
) {}

export class IpcUnavailable extends Schema.TaggedError<IpcUnavailable>()(
  "IpcUnavailable",
  {
    socketPath: Schema.String,
    reason: Schema.String,
  },
) {}

export class IpcProtocolError extends Schema.TaggedError<IpcProtocolError>()(
  "IpcProtocolError",
  {
    reason: Schema.String,
  },
) {}

export class IpcTimeout extends Schema.TaggedError<IpcTimeout>()("IpcTimeout", {
  socketPath: Schema.String,
  operation: Schema.String,
  timeoutMs: Schema.Number,
}) {}

export type IpcError =
  | IpcPathTooLong
  | IpcSocketInUse
  | IpcUnavailable
  | IpcProtocolError
  | IpcTimeout;

export type IpcHandler = (
  request: IpcRequest,
) => Effect.Effect<IpcResult, IpcErrorBody>;

export interface IpcServerOptions {
  readonly socketPath: string;
  readonly handler: IpcHandler;
  readonly readTimeout?: Duration.Input | undefined;
  readonly handlerTimeout?: Duration.Input | undefined;
  readonly probeTimeout?: Duration.Input | undefined;
  readonly maxLineBytes?: number | undefined;
}

export interface IpcClientOptions {
  readonly socketPath: string;
  readonly timeout?: Duration.Input | undefined;
  readonly maxLineBytes?: number | undefined;
}
