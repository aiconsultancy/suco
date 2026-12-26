import { Context, type Effect } from "effect";
import type { RootRun, RunQuery, StoredRun } from "suco/runs";
import type { DatabaseFailed } from "../errors.ts";

export interface RunStoreContract {
  /**
   * Keep the start or the end of each of these runs, all together. A second start changes nothing,
   * and neither does the end of a run that is not running. `take` is called when no other process
   * can write.
   */
  readonly apply: (
    take: () => ReadonlyArray<StoredRun>,
  ) => Effect.Effect<void, DatabaseFailed>;
  /** The latest root runs, oldest first. */
  readonly latest: (
    query: RunQuery,
  ) => Effect.Effect<ReadonlyArray<RootRun>, DatabaseFailed>;
}

/** Keeps the state of each run. */
export class RunStore extends Context.Service<RunStore, RunStoreContract>()(
  "suco/packages/local/src/internal/store/RunStore",
) {}
