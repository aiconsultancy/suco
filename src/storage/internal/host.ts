import {
  className,
  type Host,
  type Namespace,
  type ObjectImpl,
  ObjectState,
  type ObjectStorage,
} from "@alchemy.run/domain/DurableObjects";
import {
  type CallbackFactory,
  Callbacks,
  resolveCallbackSchedule,
} from "alchemy/Callback";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { type InputGateShape, makeInputGate } from "alchemy/Workers/InputGate";
import { objectName, parseObjectName } from "alchemy/Workers/ObjectHost";
import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  FiberSet,
  RcMap,
  Scope,
  Semaphore,
} from "effect";
import {
  encodeJson,
  type JobKey,
  type ObjectDatabase,
  parseJson,
  type StoredJob,
} from "./database.ts";

/** How long a call waits for the work that another process left. */
const CATCH_UP = "1 second";

/** How long a process waits at its start for the views of a new file. */
const PREPARATION = "5 seconds";

/** How long a process waits for its own work before it exits. */
const EXIT_PATIENCE = "5 seconds";

/** How long an object that nothing uses stays in memory. */
const IDLE = "10 seconds";

/**
 * A job this late has no process that runs it. In milliseconds. If two processes
 * run one job, Domain can put it off for a minute.
 */
const ABANDONED = 5_000;

/** A job that fails runs again after 2 seconds, then 4, up to an hour. */
const retryDelay = (attempts: number) =>
  Math.min(3_600_000, 2_000 * 2 ** attempts);

const jobName = ({ object, callback, id }: JobKey) =>
  [object, callback, id].join("\n");

type Method = (
  ...args: ReadonlyArray<unknown>
) => Effect.Effect<unknown, never, RuntimeContext | Scope.Scope>;

/** An object that is in memory. It runs one job at a time. */
interface LiveObject {
  readonly call: (
    method: string,
    args: ReadonlyArray<unknown>,
  ) => Effect.Effect<unknown>;
  readonly handlers: ReadonlyMap<
    string,
    (job: StoredJob) => Effect.Effect<void>
  >;
  readonly busy: Semaphore.Semaphore;
}

/** Domain returns an object's methods untyped, and calls each by its name. */
const isMethod = (value: unknown): value is Method =>
  typeof value === "function";

/** True for the work of the objects, which must not wait for itself. */
const InObject = Context.Reference<boolean>("suco/storage/InObject", {
  defaultValue: () => false,
});

/** One storage operation of an object at a time, as Domain expects. */
const gated = (storage: ObjectStorage, gate: InputGateShape): ObjectStorage => {
  function put<T>(key: string, value: T): Effect.Effect<void>;
  function put<T>(entries: Record<string, T>): Effect.Effect<void>;
  function put(keys: string | Record<string, unknown>, value?: unknown) {
    return typeof keys === "string"
      ? gate.storage(storage.put(keys, value))
      : gate.storage(storage.put(keys));
  }
  function erase(key: string): Effect.Effect<boolean>;
  function erase(keys: ReadonlyArray<string>): Effect.Effect<number>;
  function erase(keys: string | ReadonlyArray<string>) {
    return typeof keys === "string"
      ? gate.storage(storage.delete(keys))
      : gate.storage(storage.delete(keys));
  }
  return {
    get: (key) => gate.storage(storage.get(key)),
    put,
    delete: erase,
    list: (options) => gate.storage(storage.list(options)),
    transaction: (effect) => gate.exclusive(storage.transaction(effect)),
  };
};

/**
 * Run a Domain model's objects in this process, on storage that outlives it.
 * Domain checks its rules inside storage transactions, so other processes can
 * run the same objects on the same file.
 */
export const hostObjects = Effect.fnUntraced(function* (
  database: ObjectDatabase,
) {
  const { detached, jobs, storageOf } = database;
  const classes = new Map<string, ObjectImpl>();
  const implementationOf = (object: string) =>
    classes.get(parseObjectName(object)?.className ?? "");
  // Each run is an object, so a process that runs for weeks must forget them.
  const objects = yield* RcMap.make({
    lookup: (object: string) => build(object),
    idleTimeToLive: IDLE,
  });
  // At exit these stop in the opposite order: work still needs its objects.
  const work = yield* FiberSet.make<void>();
  yield* Effect.addFinalizer(() =>
    FiberSet.awaitEmpty(work).pipe(Effect.timeoutOption(EXIT_PATIENCE)),
  );
  const timers = yield* FiberSet.make<void>();
  // A job that never ends must not delay each later call.
  const running = new Map<string, number>();
  const count = (key: JobKey, change: 1 | -1) =>
    Effect.sync(() => {
      const name = jobName(key);
      const total = (running.get(name) ?? 0) + change;
      if (total > 0) {
        running.set(name, total);
      } else {
        running.delete(name);
      }
    });

  const inBackground = (effect: Effect.Effect<void>) =>
    FiberSet.run(
      work,
      effect.pipe(detached, Effect.provideService(InObject, true)),
    ).pipe(Effect.asVoid);

  const wake = (key: JobKey, due: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      const wait = due - (yield* Clock.currentTimeMillis);
      if (wait <= 0) {
        return yield* inBackground(runJob(key));
      }
      yield* FiberSet.run(
        timers,
        Effect.sleep(wait).pipe(
          Effect.andThen(inBackground(runJob(key))),
          detached,
        ),
      );
    });

  /**
   * Run a job, unless it is done already. An object runs one job at a time. The
   * job stays in storage until it succeeds, so a crash does not lose it.
   */
  const runJob = (key: JobKey): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* count(key, 1);
      const { handlers, busy } = yield* RcMap.get(objects, key.object);
      yield* busy.withPermit(
        Effect.gen(function* () {
          const job = yield* jobs.find(key);
          const handler = handlers.get(key.callback);
          if (job === null || handler === undefined) {
            return;
          }
          if (job.due > (yield* Clock.currentTimeMillis)) {
            return yield* wake(key, job.due);
          }
          const exit = yield* Effect.exit(handler(job));
          if (Exit.isSuccess(exit)) {
            return yield* jobs.finish(job);
          }
          if (Cause.hasInterruptsOnly(exit.cause)) {
            return;
          }
          yield* Effect.logError("A storage job failed", key, exit.cause);
          const due =
            (yield* Clock.currentTimeMillis) + retryDelay(job.attempts);
          yield* jobs.delay(job, due);
          yield* wake(key, due);
        }),
      );
    }).pipe(Effect.scoped, Effect.ensuring(count(key, -1)));

  const build: (
    object: string,
  ) => Effect.Effect<LiveObject, never, Scope.Scope> = Effect.fnUntraced(
    function* (object) {
      const implementation = implementationOf(object);
      if (implementation === undefined) {
        return yield* Effect.die(`No code for the stored object ${object}`);
      }
      const gate = yield* makeInputGate;
      const handlers = new Map<
        string,
        (job: StoredJob) => Effect.Effect<void>
      >();

      const makeCallback: CallbackFactory = <P, R>(
        callback: string,
        handler: (payload: P) => Effect.Effect<unknown, never, R>,
      ) =>
        Effect.gen(function* () {
          const context = yield* Effect.context<Exclude<R, Scope.Scope>>();
          handlers.set(callback, ({ payload }) =>
            Effect.suspend(() => handler(parseJson(payload))).pipe(
              Effect.scoped,
              Effect.provideContext(context),
              gate.call,
              Effect.asVoid,
            ),
          );
          return {
            schedule: Effect.fnUntraced(function* (id, options) {
              const now = yield* Clock.currentTimeMillis;
              const { at } = yield* resolveCallbackSchedule(
                callback,
                options,
                now,
              );
              const key = { object, callback, id };
              yield* jobs.schedule({
                ...key,
                due: at,
                payload: yield* encodeJson(options.payload).pipe(Effect.orDie),
                progress: options.progress ?? null,
              });
              yield* wake(key, at);
            }),
            cancel: (id) => jobs.cancel({ object, callback, id }),
            getStatus: (id) =>
              jobs.find({ object, callback, id }).pipe(
                Effect.map((job) =>
                  job === null
                    ? undefined
                    : {
                        scheduledAt: job.due,
                        progress: job.progress ?? undefined,
                      },
                ),
              ),
          };
        });

      const runtime = RuntimeContext.of({
        Type: "suco",
        id: object,
        env: {},
        get: () => Effect.undefined,
        set: (key) => Effect.succeed(key),
      });
      const methods = yield* implementation.pipe(
        Effect.provideService(ObjectState, {
          storage: gated(storageOf(object), gate),
          exclusive: gate.exclusive,
          // The object stays in memory until this work ends.
          waitUntil: (effect) =>
            inBackground(
              objects.pipe(
                RcMap.get(object),
                Effect.andThen(effect),
                Effect.scoped,
              ),
            ),
        }),
        Effect.provideService(RuntimeContext, runtime),
        Effect.provideService(Callbacks, { make: makeCallback }),
        gate.call,
      );
      const call = Effect.fnUntraced(function* (
        method: string,
        args: ReadonlyArray<unknown>,
      ) {
        const run = methods[method];
        if (!isMethod(run)) {
          return yield* Effect.die(`${object} has no method ${method}`);
        }
        // Objects hand each other copies, as they do between machines.
        return yield* run(...structuredClone(args)).pipe(
          Effect.map((result) => structuredClone(result)),
          Effect.provideService(RuntimeContext, runtime),
          Effect.scoped,
          gate.call,
        );
      });
      return { call, handlers, busy: Semaphore.makeUnsafe(1) };
    },
  );

  /**
   * Finish what a process that stopped too early left behind. It can stop at any
   * time, so every call from outside looks. Another version can leave jobs that
   * this one has no code for.
   */
  const catchUp = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const due = yield* jobs.dueAt(now - ABANDONED);
    const left = due.filter(
      (job) =>
        !running.has(jobName(job)) &&
        implementationOf(job.object) !== undefined,
    );
    if (left.length > 0) {
      yield* Effect.forEach(left, (job) => inBackground(runJob(job)), {
        discard: true,
      });
      yield* FiberSet.awaitEmpty(work).pipe(Effect.timeoutOption(CATCH_UP));
    }
  });

  const namespaceOf = (name: string): Namespace => ({
    getByName: (key) =>
      new Proxy(
        {},
        {
          get:
            (_, method) =>
            (...args: ReadonlyArray<unknown>) =>
              Effect.gen(function* () {
                if (!(yield* InObject)) {
                  yield* catchUp;
                }
                return yield* RcMap.get(objects, objectName(name, key)).pipe(
                  Effect.flatMap(({ call }) => call(String(method), args)),
                  Effect.scoped,
                  Effect.provideService(InObject, true),
                );
              }),
        },
      ),
  });

  const claim = {};
  return {
    declare: ({ modelName }, name, implementation) =>
      Effect.sync(() => {
        const id = className(modelName, name);
        classes.set(id, implementation);
        return namespaceOf(id);
      }),
    lookup: ({ modelName }, name) => namespaceOf(className(modelName, name)),
    background: (effect) => inBackground(effect).pipe(Effect.as(true)),
    // The work that prepares the views of a new file. A failure is not the end:
    // Domain tries again at the first call.
    begin: <E>(preparation: Effect.Effect<void, E>) =>
      preparation.pipe(
        Effect.provideService(InObject, true),
        Effect.andThen(FiberSet.awaitEmpty(work)),
        Effect.timeoutOption(PREPARATION),
        Effect.ignoreCause,
      ),
    claimKey: Effect.succeed(claim),
  } satisfies Host;
});
