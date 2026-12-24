import {
  Cause,
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
} from "effect";
import type { SecureRandom } from "effect/crypto";
import { RunHistoryUnavailable } from "./errors.ts";
import { FailRun, Run, StartRun, SucceedRun } from "./internal/run.ts";
import {
  RecordedAbility,
  type RootRun,
  RootRunId,
  RunId,
  type RunNode,
} from "./schemas.ts";

export { Run };

/** How long a read of the history can take before it is given up. */
const PATIENCE = "3 seconds";

/** How many root runs the history of an ability shows. */
export const HISTORY_LIMIT = 5;

interface RunPosition {
  readonly runId: RunId;
  readonly rootId: RootRunId;
}

/** The run that surrounds the current fiber, so nested abilities link to it. */
const CurrentRun = Context.Reference<Option.Option<RunPosition>>(
  "suco/runs/CurrentRun",
  { defaultValue: Option.none },
);

export interface RunLogContract {
  /** Record `run` as one run of `ability`, linked to the surrounding run. */
  readonly record: <A, E>(
    ability: string,
    run: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E>;
  /** The latest root runs that ran `ability`, oldest first. */
  readonly recent: (
    ability: string,
  ) => Effect.Effect<ReadonlyArray<RootRun>, RunHistoryUnavailable>;
}

const reasonOf = (cause: Cause.Cause<unknown>): string => {
  if (Cause.hasInterruptsOnly(cause)) {
    return "interrupted";
  }
  return Cause.findErrorOption(cause).pipe(
    Option.filter(Predicate.hasProperty("_tag")),
    Option.map((error) => String(error._tag)),
    Option.getOrElse(() => "defect"),
  );
};

/** The start or the end of a run of `ability`. */
export interface RunChange {
  readonly ability: string;
  readonly rootId: RootRunId;
  readonly command: StartRun | SucceedRun | FailRun;
}

export const warnNotRecorded = (ability: string, reason: unknown) =>
  Effect.logWarning(`A run of ${ability} is not recorded`, Cause.fail(reason));

/** Tell `save` when a run starts, and when it ends in any way. */
export const recordWith =
  (
    random: SecureRandom.SecureRandom["Service"],
    save: (change: RunChange) => Effect.Effect<void>,
  ): RunLogContract["record"] =>
  <A, E>(ability: string, run: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const parent = yield* CurrentRun;
      const id = yield* random.uuidV7().pipe(Effect.orDie);
      const runId = RunId.make(id);
      const rootId = Option.match(parent, {
        onNone: () => RootRunId.make(id),
        onSome: (position) => position.rootId,
      });
      const start = StartRun.make({
        runId,
        rootId,
        ability: RecordedAbility.make(ability),
        startedAt: DateTime.formatIso(yield* DateTime.now),
        parentId: Option.match(parent, {
          onNone: () => null,
          onSome: (position) => position.runId,
        }),
      });
      const finish = (exit: Exit.Exit<A, E>) =>
        Exit.isSuccess(exit)
          ? SucceedRun.make({ runId })
          : FailRun.make({ runId, reason: reasonOf(exit.cause) });

      return yield* Effect.acquireUseRelease(
        save({ ability, rootId, command: start }),
        () =>
          run.pipe(
            Effect.provideService(CurrentRun, Option.some({ runId, rootId })),
          ),
        (_, exit) => save({ ability, rootId, command: finish(exit) }),
      );
    });

/** Put runs, which are in the order of their IDs, below their root runs. */
export const rootRunsOf = (
  runs: ReadonlyArray<RunNode>,
): ReadonlyArray<RootRun> =>
  [...Map.groupBy(runs, ({ rootId }) => rootId)].map(([rootId, steps]) => ({
    rootId,
    steps,
  }));

/** Read the history of `ability`. A caller cannot do anything about the cause. */
export const readHistory = <E>(
  ability: string,
  read: Effect.Effect<ReadonlyArray<RootRun>, E>,
) =>
  read.pipe(
    Effect.timeout(PATIENCE),
    Effect.orDie,
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.logWarning(
          `The history of ${ability} is unavailable`,
          cause,
        ).pipe(Effect.andThen(RunHistoryUnavailable.make({ ability }))),
    ),
    Effect.withSpan("RunLog.recent"),
  );

export class RunLog extends Context.Service<RunLog, RunLogContract>()(
  "suco/packages/core/src/runs/service/RunLog",
) {
  /** Records nothing. Use it to test one ability on its own. */
  static readonly layerNoop = Layer.succeed(
    RunLog,
    RunLog.of({
      record: (_ability, run) => run,
      recent: () => Effect.succeed([]),
    }),
  );
}
