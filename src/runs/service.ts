import {
  Cause,
  Chunk,
  Context,
  Effect,
  Exit,
  HashMap,
  Layer,
  Option,
  Predicate,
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
      const random = yield* SecureRandom.SecureRandom;
      // The writes that no read has waited for yet, by the view key they change.
      const unread = yield* Ref.make(
        HashMap.empty<string, Chunk.Chunk<Receipt>>(),
      );

      const wrote = (key: string) => (receipt: Receipt) =>
        Ref.update(
          unread,
          HashMap.modifyAt(key, (receipts) =>
            receipts.pipe(
              Option.getOrElse(() => Chunk.empty<Receipt>()),
              Chunk.append(receipt),
              Option.some,
            ),
          ),
        );

      /**
       * Read a view once it shows every write to `key`. Runs do not wait for the
       * views, because Domain checks a late view only every 25 ms.
       */
      const upToDate = <A, E>(
        key: string,
        read: (options: {
          readonly atLeast: ReadonlyArray<Receipt>;
        }) => Effect.Effect<A, E>,
      ) =>
        Effect.gen(function* () {
          const writes = yield* Ref.get(unread);
          const atLeast = HashMap.get(writes, key).pipe(
            Option.match({ onNone: () => [], onSome: Chunk.toReadonlyArray }),
          );
          const state = yield* read({ atLeast });
          const seen = new Set(atLeast);
          yield* Ref.update(
            unread,
            HashMap.modifyAt(key, (receipts) =>
              receipts.pipe(
                Option.map(Chunk.filter((receipt) => !seen.has(receipt))),
                Option.filter(Chunk.isNonEmpty),
              ),
            ),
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
          const start = runs.StartRun({
            runId,
            rootId,
            ability: RecordedAbility.make(ability),
            parentId: Option.match(parent, {
              onNone: () => null,
              onSome: (position) => position.runId,
            }),
          });
          const finish = (exit: Exit.Exit<A, E>) =>
            Exit.isSuccess(exit)
              ? runs.SucceedRun({ runId })
              : runs.FailRun({ runId, reason: reasonOf(exit.cause) });

          return yield* Effect.acquireUseRelease(
            start.pipe(
              Effect.tap(wrote(treeKey(rootId))),
              Effect.tap(wrote(historyKey(ability))),
              Effect.orDie,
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
                Effect.orDie,
              ),
          );
        });

      const recent = Effect.fn("RunLog.recent")(
        function* (ability: string) {
          const history = yield* upToDate(historyKey(ability), (options) =>
            runs.AbilityHistory.get(RecordedAbility.make(ability), options),
          );
          return yield* Effect.forEach(history?.rootIds ?? [], (rootId) =>
            upToDate(treeKey(rootId), (options) =>
              runs.RunTree.get(rootId, options),
            ).pipe(Effect.map((tree) => ({ rootId, steps: tree?.runs ?? [] }))),
          );
        },
        (read, ability) =>
          read.pipe(
            Effect.catchTags({
              ConsistencyTimeout: () => RunHistoryUnavailable.make({ ability }),
              RpcClientError: Effect.die,
            }),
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
