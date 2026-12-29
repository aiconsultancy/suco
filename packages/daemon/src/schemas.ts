import { Schema } from "effect";
import { AbilityReference } from "suco";
import { EventType, ServiceName } from "suco/services";

/** Names a trigger rule in daemon configuration. */
export const TriggerName = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
);
export type TriggerName = typeof TriggerName.Type;

/** Controls whether a trigger starts a run while a prior run for it is active. */
export const OverlapPolicy = Schema.Literals(["skip", "allow"]);
export type OverlapPolicy = typeof OverlapPolicy.Type;

/** Named service instance configuration in `daemon.yaml` or `daemon.jsonc`. */
export const ServiceInstanceConfig = Schema.Struct({
  /** Service type to load (`cron` for built-in, or an installed external service name). */
  service: ServiceName,
  /** Service-specific JSON configuration validated against the service contract. */
  config: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});
export type ServiceInstanceConfig = typeof ServiceInstanceConfig.Type;

/** Operator trigger routing one event type from one service instance to a fixed target. */
export const TriggerConfig = Schema.Struct({
  /** Configured service instance name. */
  service: ServiceName,
  /** Declared event type on that service. */
  event: EventType,
  /** Optional exact-match predicates keyed by top-level or dotted event field path. */
  match: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  /** Fixed ability or workflow reference to invoke. */
  target: AbilityReference,
  /** Optional constant or `"$event.<path>"` input mappings for the target. */
  input: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  /** Optional absolute path to a trusted project directory containing the target. */
  project: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
  /** Required to be `true` when the resolved target has `effect === "destroys"`. */
  allowDestroys: Schema.optionalKey(Schema.Boolean),
  /** Default is `"skip"`; set `"allow"` to run overlapping invocations concurrently. */
  overlap: Schema.optionalKey(OverlapPolicy),
});
export type TriggerConfig = typeof TriggerConfig.Type;

/** Top-level schema for `daemon.yaml` and `daemon.jsonc`. */
export const DaemonConfig = Schema.Struct({
  services: Schema.optionalKey(
    Schema.Record(ServiceName, ServiceInstanceConfig),
  ),
  triggers: Schema.optionalKey(Schema.Record(TriggerName, TriggerConfig)),
});
export type DaemonConfig = typeof DaemonConfig.Type;

/** Canonical JSON value used for service instance diffing and reload checks. */
export const ServiceState = Schema.Literals([
  "starting",
  "ready",
  "failed",
  "stopping",
  "stopped",
]);
export type ServiceState = typeof ServiceState.Type;

/** Snapshot of one active run reported by `suco daemon runs`. */
export const ActiveRunInfo = Schema.Struct({
  runId: Schema.String,
  eventId: Schema.String,
  service: ServiceName,
  trigger: TriggerName,
  target: Schema.String,
  startedAt: Schema.String,
});
export type ActiveRunInfo = typeof ActiveRunInfo.Type;

/** Snapshot of one configured service instance reported by `suco daemon status`. */
export const ServiceStatusInfo = Schema.Struct({
  name: ServiceName,
  service: ServiceName,
  state: ServiceState,
  error: Schema.optionalKey(Schema.String),
});
export type ServiceStatusInfo = typeof ServiceStatusInfo.Type;

/** Daemon status payload returned over IPC. */
export const DaemonStatus = Schema.Struct({
  running: Schema.Boolean,
  pid: Schema.optionalKey(Schema.Int),
  socketPath: Schema.String,
  configPath: Schema.String,
  servicesDir: Schema.String,
  lingering: Schema.optionalKey(Schema.String),
  services: Schema.Array(ServiceStatusInfo),
  activeRuns: Schema.Array(ActiveRunInfo),
});
export type DaemonStatus = typeof DaemonStatus.Type;

/** Result returned by `suco daemon cancel <runId>`. */
export const CancelResult = Schema.Struct({
  runId: Schema.String,
  status: Schema.Literals(["cancelled", "not_found", "already_finished"]),
});
export type CancelResult = typeof CancelResult.Type;

/** Default supported filenames for daemon configuration. */
export const DAEMON_CONFIG_FILES = {
  "daemon.yaml": "yaml",
  "daemon.yml": "yaml",
  "daemon.jsonc": "jsonc",
  "daemon.json": "jsonc",
} as const;
