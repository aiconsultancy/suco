import { Effect, Exit, Layer, Queue, Semaphore } from "effect";
import { SecureRandom } from "effect/crypto";
import {
  readHistory,
  recordWith,
  RunLog,
  type StoredRun,
  warnNotRecorded,
} from "suco/runs";
import { localRunsLayer, memoryRunsLayer } from "./runs.ts";
import { RunStore } from "./store.ts";

/** How many changes can wait when the history cannot keep up. */
const MAX_WAITING = 10_000;

/** How many changes are kept together. More would stop other fibers for longer. */
const BATCH = 100;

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

/** Keep the history in a `RunStore`. Abilities do not wait for that. */
export const recorderLayer = Layer.effect(
  RunLog,
  Effect.gen(function* () {
    const store = yield* RunStore;
    const random = yield* SecureRandom.SecureRandom;
    // Abilities do not wait for their history, which can be slow or fail.
    const waiting = yield* Queue.bounded<StoredRun>(MAX_WAITING);

    /** Keep a change later. If too many wait, this one is lost. */
    const later = (change: StoredRun) =>
      Effect.suspend(() =>
        Queue.offerUnsafe(waiting, change)
          ? Effect.void
          : warnNotRecorded(change.ability, "Too many runs wait"),
      );

    /**
     * `store.apply` calls `take` only when it has the lock. So while another process has the lock,
     * the changes stay in the queue. After any other failure, the batch is lost.
     */
    const writeBatch = Effect.suspend(() => {
      const batch: Array<StoredRun> = [];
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
              (ability) => warnNotRecorded(ability, failure),
              { discard: true },
            );
          },
        ),
      );
    });
    const writing = yield* Semaphore.make(1);
    // Its log messages are about this service, and not about the code that asked for it.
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
    // At exit, this fiber stops before the last write begins, so that the two do not both wait for
    // a lock.
    yield* Queue.peek(waiting).pipe(
      Effect.andThen(writeAll),
      Effect.ignore,
      Effect.forever,
      Effect.forkScoped,
    );

    return RunLog.of({
      record: recordWith(random, later),
      recent: (query) =>
        readHistory(writeAll.pipe(Effect.andThen(store.latest(query)))),
    });
  }),
);

/**
 * Keep runs in a file that other processes can use at the same time. The oldest
 * ones are forgotten when it is full.
 */
export const localHistoryLayer = (directory: string, maxBytes: number) =>
  recorderLayer.pipe(Layer.provide(localRunsLayer(directory, maxBytes)));

/** Keep runs until the process exits, with the same limit. */
export const memoryHistoryLayer = (maxBytes: number) =>
  recorderLayer.pipe(Layer.provide(memoryRunsLayer(maxBytes)));
