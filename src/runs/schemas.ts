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

/** A run that no other ability started, with every step it caused. */
export const RootRun = Schema.Struct({
  rootId: RootRunId,
  steps: Schema.Array(RunNode),
});
export type RootRun = typeof RootRun.Type;
