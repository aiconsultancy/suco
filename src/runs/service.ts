import {
  Cause,
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { RunHistoryUnavailable } from "./errors.ts";
import { Runs, RunsApi } from "./internal/model.ts";
import { RecordedAbility, type RootRun, RootRunId, RunId } from "./schemas.ts";

/** What a command returns. A read can wait for the events of a receipt. */
interface Receipt {
  readonly stream: string;
  readonly version: number;
}

/** How long one write or read of the history can take before it is given up. */
const PATIENCE = "3 seconds";

/** Limits on what a process remembers when the history cannot keep up. */
const MAX_WAITING = 10_000;
const MAX_UNREAD = 1_000;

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

const historyKey = (ability: string) => `AbilityHistory/${ability}`;
const treeKey = (rootId: RootRunId) => `RunTree/${rootId}`;

/** The model, without a host. The composition root chooses where it runs. */
export const runsModelLayer = Runs.layer(Layer.empty);

export class RunLog extends Context.Service<RunLog, RunLogContract>()(
  "suco/runs/RunLog",
) {
  static readonly layer = Layer.effect(
    RunLog,
    Effect.gen(function* () {
      const runs = yield* RunsApi.clientInProcess;
      // A request that fails also ends the others of its client.
      const views = yield* RunsApi.clientInProcess;
      const random = yield* SecureRandom.SecureRandom;
      // Abilities do not wait for their history, which can be slow or fail.
      const writes = yield* Queue.bounded<Effect.Effect<void>>(MAX_WAITING);
      const written = Effect.gen(function* () {
        const done = yield* Deferred.make<undefined>();
        yield* Queue.offer(
          writes,
          done.pipe(Deferred.succeed(undefined), Effect.asVoid),
        );
        yield* Deferred.await(done);
      });
      yield* Queue.take(writes).pipe(
        Effect.flatMap(Effect.exit),
        Effect.forever,
        Effect.forkScoped,
      );

      /**
       * A process exits when its writes are done, or when the user stops it again.
       * The first write that fails then is the last one to be tried.
       */
      const phase = yield* Ref.make<"open" | "closing" | "closed">("open");
      yield* Effect.addFinalizer(() =>
        Ref.set(phase, "closing").pipe(
          Effect.andThen(
            Effect.raceFirst(
              written,
              stopRequest.pipe(
                Effect.andThen(Queue.size(writes)),
                Effect.flatMap((size) =>
                  Effect.logWarning(`${String(size)} history writes are lost`),
                ),
              ),
            ),
          ),
        ),
      );

      const notRecorded = (ability: string, cause: Cause.Cause<unknown>) =>
        Effect.logWarning(`A run of ${ability} is not recorded`, cause);

      /** Write later. If too many writes wait, this one is lost. */
      const later = (ability: string, write: Effect.Effect<void>) =>
        Effect.suspend(() =>
          Queue.offerUnsafe(writes, write)
            ? Effect.void
            : notRecorded(ability, Cause.die("Too many runs wait")),
        );
      /** Whether the write succeeded. */
      const attempt = <E>(ability: string, write: Effect.Effect<void, E>) =>
        Effect.gen(function* () {
          if ((yield* Ref.get(phase)) === "closed") {
            return yield* Effect.die("The process stops");
          }
          yield* write.pipe(Effect.timeout(PATIENCE), Effect.orDie);
          return true;
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Ref.update(phase, (now) =>
                now === "open" ? now : "closed",
              ).pipe(
                Effect.andThen(notRecorded(ability, cause)),
                Effect.as(false),
              ),
          ),
        );

      // Views follow the writes, a little later. A read waits for these.
      const unread = yield* Ref.make<
        ReadonlyArray<{ readonly key: string; readonly receipt: Receipt }>
      >([]);
      const wrote = (key: string) => (receipt: Receipt) =>
        Ref.update(unread, (all) =>
          [...all, { key, receipt }].slice(-MAX_UNREAD),
        );
      const upToDate = Effect.fnUntraced(function* <A, E>(
        key: string,
        read: (options: {
          readonly atLeast: ReadonlyArray<Receipt>;
        }) => Effect.Effect<A, E>,
      ) {
        const all = yield* Ref.get(unread);
        const waited = new Set(all.filter((write) => write.key === key));
        const state = yield* read({
          atLeast: [...waited].map(({ receipt }) => receipt),
        });
        yield* Ref.update(unread, (now) =>
          now.filter((write) => !waited.has(write)),
        );
        return state;
      });

      const record = <A, E>(ability: string, run: Effect.Effect<A, E>) =>
        Effect.gen(function* () {
          const parent = yield* CurrentRun;
          const id = yield* random.uuidV7().pipe(Effect.orDie);
          const runId = RunId.make(id);
          const rootId = Option.match(parent, {
            onNone: () => RootRunId.make(id),
            onSome: (position) => position.rootId,
          });
          const now = yield* DateTime.now;
          const start = runs.StartRun({
            runId,
            rootId,
            ability: RecordedAbility.make(ability),
            startedAt: DateTime.formatIso(now),
            parentId: Option.match(parent, {
              onNone: () => null,
              onSome: (position) => position.runId,
            }),
          });
          const finish = (exit: Exit.Exit<A, E>) =>
            Exit.isSuccess(exit)
              ? runs.SucceedRun({ runId })
              : runs.FailRun({ runId, reason: reasonOf(exit.cause) });
          const started = yield* Ref.make(false);

          return yield* Effect.acquireUseRelease(
            start.pipe(
              Effect.tap(wrote(treeKey(rootId))),
              Effect.tap(wrote(historyKey(ability))),
              (write) => attempt(ability, write),
              Effect.flatMap((succeeded) => Ref.set(started, succeeded)),
              (write) => later(ability, write),
            ),
            () =>
              run.pipe(
                Effect.provideService(
                  CurrentRun,
                  Option.some({ runId, rootId }),
                ),
              ),
            (_, exit) =>
              finish(exit).pipe(
                Effect.tap(wrote(treeKey(rootId))),
                (write) => attempt(ability, write),
                Effect.when(Ref.get(started)),
                Effect.asVoid,
                (write) => later(ability, write),
              ),
          );
        });

      const recent = Effect.fn("RunLog.recent")(
        function* (ability: string) {
          yield* written;
          const history = yield* upToDate(historyKey(ability), (options) =>
            views.AbilityHistory.get(RecordedAbility.make(ability), options),
          );
          const trees = yield* Effect.forEach(
            history?.rootIds ?? [],
            (rootId) =>
              upToDate(treeKey(rootId), (options) =>
                views.RunTree.get(rootId, options),
              ).pipe(
                Effect.map((tree) => ({ rootId, steps: tree?.runs ?? [] })),
              ),
          );
          // The steps of a run in another process can arrive later than its root.
          return trees.filter(({ steps }) => steps.length > 0);
        },
        (read, ability) =>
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
