import {
  Cause,
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Struct,
} from "effect";
import type { SecureRandom } from "effect/crypto";
import { RunHistoryUnavailable } from "./errors.ts";
import {
  type Caller,
  RecordedAbility,
  type RootRun,
  RootRunId,
  RunId,
  type RunNode,
  type StoredRun,
} from "./schemas.ts";

/** How long a read of the history can take before it is given up. */
const PATIENCE = "3 seconds";

/** How many root runs the history shows if a query does not set a limit. */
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

/** The run ID reserved for a root run started by the current fiber. */
const NextRunId = Context.Reference<Option.Option<RunId>>(
  "suco/runs/NextRunId",
  { defaultValue: Option.none },
);

/**
 * Use `runId` for a root run recorded by the wrapped effect. Nested runs always mint their own ID
 * and link to the surrounding run.
 */
export const withRunId = (runId: RunId) =>
  Effect.provideService(NextRunId, Option.some(runId));

/**
 * Who called what runs now. The code that starts abilities sets it. An ability does not need it.
 */
export const CurrentCaller = Context.Reference<Caller>(
  "suco/runs/CurrentCaller",
  { defaultValue: () => ({ session: null, trace: null }) },
);

/** Which root runs to show: those that have a run with all of these values. */
export interface RunQuery {
  readonly ability?: string;
  readonly session?: string;
  readonly trace?: string;
  readonly limit?: number;
}

/** The columns that `query` asks for. Only these names can be in an SQL statement. */
export const filtersOf = (query: RunQuery) =>
  (["ability", "session", "trace"] as const).flatMap((column) => {
    const value = query[column];
    return value === undefined ? [] : [{ column, value }];
  });

export interface RunLogContract {
  /** Record `run` as one run of `ability`, linked to the surrounding run. */
  readonly record: <A, E>(
    ability: string,
    run: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E>;
  /** The latest root runs, oldest first. */
  readonly recent: (
    query: RunQuery,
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

export const warnNotRecorded = (ability: string, reason: unknown) =>
  Effect.logWarning(`A run of ${ability} is not recorded`, Cause.fail(reason));

const resolveRunIds = (
  random: SecureRandom.SecureRandom["Service"],
  parent: Option.Option<RunPosition>,
) =>
  Effect.gen(function* () {
    const provided = yield* NextRunId;
    if (Option.isNone(parent) && Option.isSome(provided)) {
      return {
        runId: provided.value,
        rootId: RootRunId.make(provided.value),
      };
    }
    const id = yield* random.uuidV7().pipe(Effect.orDie);
    return {
      runId: RunId.make(id),
      rootId: Option.match(parent, {
        onNone: () => RootRunId.make(id),
        onSome: (position) => position.rootId,
      }),
    };
  });

/**
 * Give `save` a run when it starts, and again when it ends in any way. A run starts once and ends
 * once, so the store must refuse each other change.
 */
export const recordWith =
  (
    random: SecureRandom.SecureRandom["Service"],
    save: (run: StoredRun) => Effect.Effect<void>,
  ): RunLogContract["record"] =>
  <A, E>(ability: string, run: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const parent = yield* CurrentRun;
      const { runId, rootId } = yield* resolveRunIds(random, parent);
      const started: StoredRun = {
        ...(yield* CurrentCaller),
        runId,
        rootId,
        ability: RecordedAbility.make(ability),
        startedAt: DateTime.formatIso(yield* DateTime.now),
        parentId: Option.match(parent, {
          onNone: () => null,
          onSome: (position) => position.runId,
        }),
        status: "running",
        reason: null,
      };
      const ended = (exit: Exit.Exit<A, E>): StoredRun =>
        Exit.isSuccess(exit)
          ? { ...started, status: "succeeded" }
          : { ...started, status: "failed", reason: reasonOf(exit.cause) };

      return yield* Effect.acquireUseRelease(
        save(started),
        () =>
          run.pipe(
            Effect.provideService(CurrentRun, Option.some({ runId, rootId })),
            Effect.provideService(NextRunId, Option.none()),
          ),
        (_, exit) => save(ended(exit)),
      );
    });

/** Put runs, which are in the order of their IDs, below their root runs. */
export const rootRunsOf = (
  runs: ReadonlyArray<RunNode & Partial<Caller>>,
): ReadonlyArray<RootRun> =>
  [...Map.groupBy(runs, ({ rootId }) => rootId)].map(([rootId, steps]) => ({
    rootId,
    session: steps[0]?.session ?? null,
    trace: steps[0]?.trace ?? null,
    steps: steps.map(Struct.omit(["session", "trace"])),
  }));

/** Read the history. A caller cannot do anything about the cause. */
export const readHistory = <E>(
  read: Effect.Effect<ReadonlyArray<RootRun>, E>,
) =>
  read.pipe(
    Effect.timeout(PATIENCE),
    Effect.orDie,
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.logWarning("The history is unavailable", cause).pipe(
          Effect.andThen(RunHistoryUnavailable.make()),
        ),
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
