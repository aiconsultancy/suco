import { Context, type Effect } from "effect";
import type { DatabaseFailed } from "../../storage/index.ts";
import type { RootRun, RootRunId } from "../schemas.ts";
import type { FailRun, StartRun, SucceedRun } from "./run.ts";

/** A command for one run, and the root run that it belongs to. */
export interface Change {
  readonly rootId: RootRunId;
  readonly command: StartRun | SucceedRun | FailRun;
}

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
  "suco/runs/RunStore",
) {}
