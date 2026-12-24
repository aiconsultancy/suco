import { Context, type Effect } from "effect";
import type { RootRun, RunNode } from "suco/runs";
import type { DatabaseFailed } from "../errors.ts";

export interface RunStoreContract {
  /**
   * Keep the start or the end of each of these runs, together. A start of a run
   * that is there, and an end of one that does not run, change nothing. `take` is
   * called when no other process can write.
   */
  readonly apply: (
    take: () => ReadonlyArray<RunNode>,
  ) => Effect.Effect<void, DatabaseFailed>;
  /** The latest root runs that ran `ability`, oldest first. */
  readonly latest: (
    ability: string,
  ) => Effect.Effect<ReadonlyArray<RootRun>, DatabaseFailed>;
}

/** Keeps the state of each run. */
export class RunStore extends Context.Service<RunStore, RunStoreContract>()(
  "suco/packages/local/src/internal/store/RunStore",
) {}
