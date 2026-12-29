import { Schema } from "effect";

export { DaemonConfigInvalid } from "./internal/config.ts";
export {
  type IpcError,
  IpcPathTooLong,
  IpcProtocolError,
  IpcSocketInUse,
  IpcTimeout,
  IpcUnavailable,
} from "./internal/ipc.ts";
export { OsServiceError } from "./internal/os-service.ts";
export { DaemonPathInvalid } from "./internal/paths.ts";
export { DaemonRouteInvalid } from "./internal/router.ts";

/** Failed to load a service type implementation (built-in or external). */
export class DaemonServiceLoadFailed extends Schema.TaggedError<DaemonServiceLoadFailed>()(
  "DaemonServiceLoadFailed",
  {
    service: Schema.String,
    reason: Schema.String,
  },
) {}

/** Failed to resolve or trust-verify an ability target for a trigger. */
export class DaemonTargetUnavailable extends Schema.TaggedError<DaemonTargetUnavailable>()(
  "DaemonTargetUnavailable",
  {
    trigger: Schema.String,
    target: Schema.String,
    project: Schema.optionalKey(Schema.String),
    reason: Schema.String,
  },
) {}

/** Hot configuration reload failed; the previous configuration remains active. */
export class DaemonReloadFailed extends Schema.TaggedError<DaemonReloadFailed>()(
  "DaemonReloadFailed",
  {
    problems: Schema.NonEmptyArray(Schema.String),
  },
) {}

/** Daemon shutdown timed out before every active run or service finished cleanup. */
export class DaemonShutdownIncomplete extends Schema.TaggedError<DaemonShutdownIncomplete>()(
  "DaemonShutdownIncomplete",
  {
    pendingRuns: Schema.Int,
    pendingServices: Schema.Int,
    reason: Schema.String,
  },
) {}
