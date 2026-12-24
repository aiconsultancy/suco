import { Context, type Effect } from "effect";
import type { RootRun, RunChange } from "suco/runs";
import type { DatabaseFailed } from "../errors.ts";

/** A command for one run, and the root run that it belongs to. */
export type Change = Omit<RunChange, "ability">;

export interface RunStoreContract {
  /**
   * Decide each change on the stored state of its run, and keep the results
   * together. `take` is called when no other process can write.
   */
  readonly apply: (
    take: () => ReadonlyArray<Change>,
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
