import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";
import { RunId, RunNode } from "../schemas.ts";

const { rootId, parentId, ability, startedAt } = RunNode.fields;
const start = { rootId, parentId, ability, startedAt };

export class RunStarted extends Domain.Event("RunStarted", start) {}
export class RunSucceeded extends Domain.Event("RunSucceeded", {}) {}
export class RunFailed extends Domain.Event("RunFailed", {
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

/** One execution of an ability. It starts once and finishes once. */
export class Run extends Domain.Aggregate("Run", {
  id: RunId,
  state: Schema.NullOr(RunNode),
  initial: null,
  commands: [StartRun, SucceedRun, FailRun],
  keyOf: (command) => command.runId,
  decide: {
    StartRun: (run, { rootId, parentId, ability, startedAt }) =>
      run === null
        ? [RunStarted.make({ rootId, parentId, ability, startedAt })]
        : RunAlreadyStarted.make(),
    SucceedRun: (run) =>
      run?.status === "running" ? [RunSucceeded.make()] : RunNotRunning.make(),
    FailRun: (run, { reason }) =>
      run?.status === "running"
        ? [RunFailed.make({ reason })]
        : RunNotRunning.make(),
  },
  evolve: {
    RunStarted: (_, { rootId, parentId, ability, startedAt }, { id }) => ({
      runId: id,
      rootId,
      parentId,
      ability,
      startedAt,
      status: "running" as const,
      reason: null,
    }),
    RunSucceeded: (run) =>
      run === null ? null : { ...run, status: "succeeded" as const },
    RunFailed: (run, { reason }) =>
      run === null ? null : { ...run, status: "failed" as const, reason },
  },
  transitions: {
    AFinishedRunStaysFinished: ({ before, after }) =>
      before === null ||
      before.status === "running" ||
      after?.status === before.status,
    ARunKeepsItsPlace: ({ before, after }) =>
      before === null ||
      (after?.rootId === before.rootId && after.parentId === before.parentId),
  },
}) {}
