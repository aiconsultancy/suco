import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";
import { RecordedAbility, RootRunId, RunId } from "../schemas.ts";

const lineage = { ability: RecordedAbility, rootId: RootRunId };
const start = {
  ...lineage,
  parentId: Schema.NullOr(RunId),
  startedAt: Schema.String,
};

export class RunStarted extends Domain.Event("RunStarted", start) {}
export class RunSucceeded extends Domain.Event("RunSucceeded", lineage) {}
export class RunFailed extends Domain.Event("RunFailed", {
  ...lineage,
  reason: Schema.String,
}) {}

export class RunAlreadyStarted extends Domain.Rejection("RunAlreadyStarted") {}
export class RunNotRunning extends Domain.Rejection("RunNotRunning") {}

export class StartRun extends Domain.Command("StartRun", {
  input: { runId: RunId, ...start },
  events: [RunStarted],
  rejects: [RunAlreadyStarted],
}) {}
export class SucceedRun extends Domain.Command("SucceedRun", {
  input: { runId: RunId },
  events: [RunSucceeded],
  rejects: [RunNotRunning],
}) {}
export class FailRun extends Domain.Command("FailRun", {
  input: { runId: RunId, reason: Schema.String },
  events: [RunFailed],
  rejects: [RunNotRunning],
}) {}

const RunState = Schema.Union([
  Schema.TaggedStruct("Unstarted", {}),
  Schema.TaggedStruct("Running", lineage),
  Schema.TaggedStruct("Finished", { succeeded: Schema.Boolean }),
]);

/** One execution of an ability. It starts once and finishes once. */
export class Run extends Domain.Aggregate("Run", {
  id: RunId,
  state: RunState,
  initial: { _tag: "Unstarted" },
  commands: [StartRun, SucceedRun, FailRun],
  keyOf: (command) => command.runId,
  decide: {
    StartRun: (run, { ability, rootId, parentId, startedAt }) =>
      run._tag === "Unstarted"
        ? [RunStarted.make({ ability, rootId, parentId, startedAt })]
        : RunAlreadyStarted.make(),
    SucceedRun: (run) =>
      run._tag === "Running"
        ? [RunSucceeded.make({ ability: run.ability, rootId: run.rootId })]
        : RunNotRunning.make(),
    FailRun: (run, { reason }) =>
      run._tag === "Running"
        ? [RunFailed.make({ ability: run.ability, rootId: run.rootId, reason })]
        : RunNotRunning.make(),
  },
  evolve: {
    RunStarted: (_, { ability, rootId }) => ({
      _tag: "Running" as const,
      ability,
      rootId,
    }),
    RunSucceeded: () => ({ _tag: "Finished" as const, succeeded: true }),
    RunFailed: () => ({ _tag: "Finished" as const, succeeded: false }),
  },
  transitions: {
    AFinishedRunStaysFinished: ({ before, after }) =>
      before._tag !== "Finished" || after._tag === "Finished",
  },
}) {}
