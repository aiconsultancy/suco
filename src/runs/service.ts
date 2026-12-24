import {
  Cause,
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Queue,
  Semaphore,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { RunHistoryUnavailable } from "./errors.ts";
import { FailRun, StartRun, SucceedRun } from "./internal/run.ts";
import { type Change, RunStore } from "./internal/store.ts";
import { RecordedAbility, type RootRun, RootRunId, RunId } from "./schemas.ts";

/** How long a read of the history can take before it is given up. */
const PATIENCE = "3 seconds";

/** How many changes can wait when the history cannot keep up. */
const MAX_WAITING = 10_000;

/** How many changes are kept together. More would stop other fibers for longer. */
const BATCH = 100;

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

/** Ctrl-C, or another request to stop, that arrives from now on. */
const stopRequest = Effect.callback<void>((resume) => {
  const ignore = () => {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  };
  const stop = () => {
    ignore();
    resume(Effect.void);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return Effect.sync(ignore);
});

/** A change that is not kept yet. */
interface Waiting extends Change {
  readonly ability: string;
}

export class RunLog extends Context.Service<RunLog, RunLogContract>()(
  "suco/runs/RunLog",
) {
  static readonly layer = Layer.effect(
    RunLog,
    Effect.gen(function* () {
      const store = yield* RunStore;
      const random = yield* SecureRandom.SecureRandom;
      // Abilities do not wait for their history, which can be slow or fail.
      const waiting = yield* Queue.bounded<Waiting>(MAX_WAITING);

      const notRecorded = (ability: string, reason: unknown) =>
        Effect.logWarning(
          `A run of ${ability} is not recorded`,
          Cause.fail(reason),
        );

      /** Keep a change later. If too many wait, this one is lost. */
      const later = (change: Waiting) =>
        Effect.suspend(() =>
          Queue.offerUnsafe(waiting, change)
            ? Effect.void
            : notRecorded(change.ability, "Too many runs wait"),
        );

      /**
       * Changes wait while another process has the lock, because they are taken
       * after that. Any other failure loses them.
       */
      const writeBatch = Effect.suspend(() => {
        const batch: Array<Waiting> = [];
        const take = () => {
          while (batch.length < BATCH) {
            const next = Queue.takeUnsafe(waiting);
            if (next === undefined || Exit.isFailure(next)) {
              break;
            }
            batch.push(next.value);
          }
          return batch;
        };
        return store.apply(take).pipe(
          Effect.catchIf(
            ({ locked }) => !locked || batch.length > 0,
            (failure) => {
              const lost = batch.length > 0 ? batch : take();
              return Effect.forEach(
                new Set(lost.map(({ ability }) => ability)),
                (ability) => notRecorded(ability, failure),
                { discard: true },
              );
            },
          ),
        );
      });
      const writing = yield* Semaphore.make(1);
      // What it logs is about this service, and not about who asks for it.
      const context = yield* Effect.context();
      const writeAll = writing
        .withPermit(
          Effect.whileLoop({
            while: () => Queue.sizeUnsafe(waiting) > 0,
            body: () => writeBatch.pipe(Effect.andThen(Effect.yieldNow)),
            step: () => undefined,
          }),
        )
        .pipe(Effect.provideContext(context));
      // A process exits when its history is kept, or when the user stops it again.
      yield* Effect.addFinalizer(() =>
        writeAll.pipe(
          Effect.ignore,
          Effect.raceFirst(stopRequest),
          Effect.andThen(Queue.size(waiting)),
          Effect.flatMap((size) =>
            size === 0
              ? Effect.void
              : Effect.logWarning(`${String(size)} history writes are lost`),
          ),
        ),
      );
      // At exit this stops first, so its wait for a lock is not added to that one.
      yield* Queue.peek(waiting).pipe(
        Effect.andThen(writeAll),
        Effect.ignore,
        Effect.forever,
        Effect.forkScoped,
      );

      const record = <A, E>(ability: string, run: Effect.Effect<A, E>) =>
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
            later({ ability, rootId, command: start }),
            () =>
              run.pipe(
                Effect.provideService(
                  CurrentRun,
                  Option.some({ runId, rootId }),
                ),
              ),
            (_, exit) => later({ ability, rootId, command: finish(exit) }),
          );
        });

      const recent = Effect.fn("RunLog.recent")((ability: string) =>
        writeAll.pipe(
          Effect.andThen(store.latest(ability)),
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
        ),
      );

      return RunLog.of({ record, recent });
    }),
  );

  /** Records nothing. Use it to test one ability on its own. */
  static readonly layerNoop = Layer.succeed(
    RunLog,
    RunLog.of({
      record: (_ability, run) => run,
      recent: () => Effect.succeed([]),
    }),
  );
}
