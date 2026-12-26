import { Schema } from "effect";

export const RunId = Schema.String.pipe(Schema.brand("RunId"));
export type RunId = typeof RunId.Type;

export const RootRunId = Schema.String.pipe(Schema.brand("RootRunId"));
export type RootRunId = typeof RootRunId.Type;

export const RecordedAbility = Schema.String.pipe(
  Schema.brand("RecordedAbility"),
);
export type RecordedAbility = typeof RecordedAbility.Type;

export const RunStatus = Schema.Literals(["running", "succeeded", "failed"]);

export const RunNode = Schema.Struct({
  runId: RunId,
  rootId: RootRunId,
  parentId: Schema.NullOr(RunId),
  ability: RecordedAbility,
  startedAt: Schema.String.annotate({ format: "date-time" }),
  status: RunStatus,
  reason: Schema.NullOr(Schema.String),
});
export type RunNode = typeof RunNode.Type;

/** Who called, if that is known: a session of an agent, and a name that joins calls. */
export const Caller = Schema.Struct({
  session: Schema.NullOr(Schema.String),
  trace: Schema.NullOr(Schema.String),
});
export type Caller = typeof Caller.Type;

/** A run with its caller, as a store gets it and gives it back. */
export const StoredRun = Schema.Struct({ ...RunNode.fields, ...Caller.fields });
export type StoredRun = typeof StoredRun.Type;

/** A run that no other ability started, with every step it caused. */
export const RootRun = Schema.Struct({
  rootId: RootRunId,
  ...Caller.fields,
  steps: Schema.Array(RunNode),
});
export type RootRun = typeof RootRun.Type;
