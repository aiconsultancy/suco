import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";
import {
  RecordedAbility,
  RootRunId,
  type RunId,
  RunNode,
  type RunNode as Node,
} from "../schemas.ts";
import { Run } from "./run.ts";

// Runs can arrive here in any order. Their IDs sort by the time they started.
// Each event of a view is stored with a copy of its state, so these have none.

/** How many root runs an ability's history keeps. */
const HISTORY_LIMIT = 5;

type Outcome = Pick<Node, "status" | "reason">;

const TreeState = Schema.Struct({ runs: Schema.Array(RunNode) });

const finished = (
  { runs }: typeof TreeState.Type,
  runId: RunId,
  outcome: Outcome,
): typeof TreeState.Type => ({
  runs: runs.map((node) =>
    node.runId === runId ? { ...node, ...outcome } : node,
  ),
});

/** Every run a root run caused: the executed graph of a composite ability. */
export class RunTree extends Domain.View("RunTree", {
  from: [Run],
  key: RootRunId,
  keyOf: { Run: ({ event }) => event.rootId },
  state: TreeState,
  initial: { runs: [] },
  events: [],
  evolve: {
    RunStarted: (
      { runs },
      { ability, rootId, parentId, startedAt },
      { source },
    ) => ({
      runs: [
        ...runs,
        {
          runId: source.id,
          rootId,
          parentId,
          ability,
          startedAt,
          status: "running" as const,
          reason: null,
        },
      ].toSorted((a, b) => (a.runId < b.runId ? -1 : 1)),
    }),
    RunSucceeded: (view, _, { source }) =>
      finished(view, source.id, { status: "succeeded", reason: null }),
    RunFailed: (view, { reason }, { source }) =>
      finished(view, source.id, { status: "failed", reason }),
  },
}) {}

/** The latest root runs that ran an ability, newest last. */
export class AbilityHistory extends Domain.View("AbilityHistory", {
  from: [Run],
  key: RecordedAbility,
  keyOf: { Run: ({ event }) => event.ability },
  state: Schema.Struct({ rootIds: Schema.Array(RootRunId) }),
  initial: { rootIds: [] },
  events: [],
  evolve: {
    RunStarted: ({ rootIds }, { rootId }) => ({
      rootIds: [...rootIds.filter((id) => id !== rootId), rootId]
        .toSorted()
        .slice(-HISTORY_LIMIT),
    }),
  },
}) {}
