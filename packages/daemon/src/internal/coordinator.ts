import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Option,
  Ref,
  type Schema,
} from "effect";
import {
  applyBeginStop,
  applyCommitReload,
  type BeginStopResult,
  type CoordinatorState,
  EMPTY_SIGNALS,
  type EventAdmission,
  type HandoverSignal,
  type ReloadFiber,
  type Signal,
  type StopSignal,
  updateGenerationLease,
} from "./coordinator-state.ts";
import type { Generation } from "./dispatch.ts";
import type { LiveService } from "./service-instance.ts";

export type {
  BeginStopResult,
  CommitReloadResult,
  CoordinatorPhase,
  EventAdmission,
  HandoverOutcome,
  ReloadResult,
  StagedEntry,
  StopResult,
} from "./coordinator-state.ts";

const wakeWaiters = (waiters: ReadonlyArray<Signal>) =>
  Effect.forEach(waiters, (waiter) => Deferred.succeed(waiter, undefined), {
    discard: true,
  });

const awaitDrain = (
  stateRef: Ref.Ref<CoordinatorState>,
  isDrained: (s: CoordinatorState) => boolean,
  addWaiter: (s: CoordinatorState, waiter: Signal) => CoordinatorState,
) =>
  Effect.gen(function* () {
    const waiter = yield* Deferred.make<void>();
    const registered = yield* Ref.modify(stateRef, (s) =>
      isDrained(s)
        ? ([false, s] as const)
        : ([true, addWaiter(s, waiter)] as const),
    );
    if (registered) {
      yield* Deferred.await(waiter);
    }
  });

/**
 * Create the single-Ref state coordinator unifying service ownership,
 * generation leases, staged reload handover, dispatch draining, and shutdown serialization.
 */
export const makeCoordinator = Effect.fnUntraced(function* (
  initialGeneration: Generation,
) {
  const stateRef = yield* Ref.make<CoordinatorState>({
    nextInstanceId: 1,
    phase: "running",
    activeGenerationId: initialGeneration.id,
    generations: new Map([
      [
        initialGeneration.id,
        { generation: initialGeneration, active: 0, retired: false },
      ],
    ]),
    openGenerations: new Set([initialGeneration.id]),
    services: new Map(),
    activeServiceIds: new Set(),
    openServices: new Map(),
    staged: new Map(),
    stagedEvents: [],
    activeDispatches: 0,
    dispatchDrainWaiters: [],
    openServicesDrainWaiters: [],
    openGenerationsDrainWaiters: [],
    reloadFiber: Option.none(),
    cleanupDone: Option.none(),
    cleanupCompleted: false,
    cleanupFailed: false,
    activeStopWait: Option.none(),
  });

  const settleGenerationClose = (generationId: number, failed: boolean) =>
    stateRef.pipe(
      Ref.modify((s) => {
        const openGenerations = new Set(s.openGenerations);
        openGenerations.delete(generationId);
        const drained = openGenerations.size === 0;
        return [
          drained ? s.openGenerationsDrainWaiters : EMPTY_SIGNALS,
          {
            ...s,
            openGenerations,
            cleanupFailed: s.cleanupFailed || failed,
            openGenerationsDrainWaiters: drained
              ? []
              : s.openGenerationsDrainWaiters,
          },
        ] as const;
      }),
      Effect.flatMap(wakeWaiters),
    );

  const wrapGenerationClose = (gen: Generation): Generation => ({
    ...gen,
    closeScope: gen.closeScope.pipe(
      Effect.onExit((exit) =>
        settleGenerationClose(gen.id, Exit.isFailure(exit)),
      ),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logError(
            `Generation ${String(gen.id)} cleanup failed: ${Cause.pretty(cause)}`,
          ),
      ),
    ),
  });

  const closeMaybe = (gen: Option.Option<Generation>) =>
    Option.isSome(gen)
      ? wrapGenerationClose(gen.value).closeScope
      : Effect.void;

  const nextInstanceId = Ref.modify(stateRef, (s) => [
    s.nextInstanceId,
    { ...s, nextInstanceId: s.nextInstanceId + 1 },
  ]);

  const registerInitialService = (instance: LiveService) =>
    Ref.update(stateRef, (s) => ({
      ...s,
      services: new Map(s.services).set(instance.name, instance),
      activeServiceIds: new Set(s.activeServiceIds).add(instance.id),
      openServices: new Map(s.openServices).set(instance.id, instance),
    }));

  const registerStagedService = (
    instance: LiveService,
    handover: HandoverSignal,
  ) =>
    Ref.update(stateRef, (s) => ({
      ...s,
      openServices: new Map(s.openServices).set(instance.id, instance),
      staged: new Map(s.staged).set(instance.id, {
        handover,
        startDone: false,
      }),
    }));

  const markStagedStartDone = (instanceId: number) =>
    Ref.update(stateRef, (s) => {
      const reg = s.staged.get(instanceId);
      return reg === undefined
        ? s
        : {
            ...s,
            staged: new Map(s.staged).set(instanceId, {
              ...reg,
              startDone: true,
            }),
          };
    });

  const markServiceFailed = (instanceId: number) =>
    Ref.update(stateRef, (s) => {
      const activeServiceIds = new Set(s.activeServiceIds);
      activeServiceIds.delete(instanceId);
      const staged = new Map(s.staged);
      staged.delete(instanceId);
      return {
        ...s,
        activeServiceIds,
        staged,
        stagedEvents: s.stagedEvents.filter(
          (entry) => entry.instance.id !== instanceId,
        ),
      };
    });

  const markServiceClosed = (instanceId: number) =>
    stateRef.pipe(
      Ref.modify((s) => {
        const openServices = new Map(s.openServices);
        openServices.delete(instanceId);
        const activeServiceIds = new Set(s.activeServiceIds);
        activeServiceIds.delete(instanceId);
        const drained = openServices.size === 0;
        return [
          drained ? s.openServicesDrainWaiters : EMPTY_SIGNALS,
          {
            ...s,
            openServices,
            activeServiceIds,
            openServicesDrainWaiters: drained ? [] : s.openServicesDrainWaiters,
          },
        ] as const;
      }),
      Effect.flatMap(wakeWaiters),
    );

  const admitEvent = (
    instance: LiveService,
    eventType: string,
    payload: Schema.Json,
    done: Signal,
  ): Effect.Effect<EventAdmission> =>
    Ref.modify(stateRef, (s): readonly [EventAdmission, CoordinatorState] => {
      if (s.phase !== "running") {
        return [{ kind: "closed" }, s];
      }
      if (s.activeServiceIds.has(instance.id)) {
        const lease = s.generations.get(s.activeGenerationId);
        if (lease === undefined) {
          return [{ kind: "closed" }, s];
        }
        return [
          { kind: "admitted", generation: lease.generation },
          {
            ...s,
            generations: new Map(s.generations).set(s.activeGenerationId, {
              ...lease,
              active: lease.active + 1,
            }),
            activeDispatches: s.activeDispatches + 1,
          },
        ];
      }
      const stagedReg = s.staged.get(instance.id);
      if (stagedReg !== undefined) {
        if (!stagedReg.startDone) {
          return [{ kind: "rejected" }, s];
        }
        return [
          {
            kind: "staged",
            handover: stagedReg.handover,
            done,
          },
          {
            ...s,
            stagedEvents: [
              ...s.stagedEvents,
              { instance, eventType, payload, done },
            ],
          },
        ];
      }
      return [{ kind: "closed" }, s];
    });

  const finishDispatch = (generationId: number) =>
    stateRef.pipe(
      Ref.modify((s) => {
        const nextDispatches = Math.max(0, s.activeDispatches - 1);
        const drained = nextDispatches === 0;
        const { generations, toClose } = updateGenerationLease(
          s.generations,
          generationId,
          "decrement",
        );
        return [
          {
            waiters: drained ? s.dispatchDrainWaiters : EMPTY_SIGNALS,
            toClose,
          },
          {
            ...s,
            generations,
            activeDispatches: nextDispatches,
            dispatchDrainWaiters: drained ? [] : s.dispatchDrainWaiters,
          },
        ] as const;
      }),
      Effect.flatMap(({ waiters, toClose }) =>
        wakeWaiters(waiters).pipe(Effect.andThen(closeMaybe(toClose))),
      ),
      Effect.uninterruptible,
    );

  const acquireRunLease = (generationId: number) =>
    Ref.update(stateRef, (s) => {
      const lease = s.generations.get(generationId);
      return lease === undefined
        ? s
        : {
            ...s,
            generations: new Map(s.generations).set(generationId, {
              ...lease,
              active: lease.active + 1,
            }),
          };
    });

  const releaseRunLease = (generationId: number) =>
    stateRef.pipe(
      Ref.modify((s) => {
        const { generations, toClose } = updateGenerationLease(
          s.generations,
          generationId,
          "decrement",
        );
        return [toClose, { ...s, generations }] as const;
      }),
      Effect.flatMap(closeMaybe),
      Effect.uninterruptible,
    );

  const beginReload = (fiber: ReloadFiber) =>
    Ref.modify(stateRef, (s) =>
      s.phase !== "running"
        ? ([false, s] as const)
        : ([true, { ...s, reloadFiber: Option.some(fiber) }] as const),
    );

  const endReload = (fiber: ReloadFiber) =>
    Ref.update(stateRef, (s) =>
      Option.isSome(s.reloadFiber) && s.reloadFiber.value === fiber
        ? { ...s, reloadFiber: Option.none() }
        : s,
    );

  const abortStaged = (stagedIds: ReadonlySet<number>) =>
    Ref.update(stateRef, (s) => {
      const staged = new Map(s.staged);
      for (const id of stagedIds) {
        staged.delete(id);
      }
      return {
        ...s,
        staged,
        stagedEvents: s.stagedEvents.filter(
          (entry) => !stagedIds.has(entry.instance.id),
        ),
      };
    });

  const beginStop = (
    freshCleanupDone: Signal,
    freshWaitDeferred: StopSignal,
  ): Effect.Effect<BeginStopResult> =>
    Ref.modify(stateRef, (s) =>
      applyBeginStop(s, freshCleanupDone, freshWaitDeferred),
    );

  const finishStopWait = (waitDeferred: StopSignal) =>
    Ref.update(stateRef, (s) =>
      Option.isSome(s.activeStopWait) && s.activeStopWait.value === waitDeferred
        ? { ...s, activeStopWait: Option.none() }
        : s,
    );

  const retireActiveGeneration = Ref.modify(stateRef, (s) => {
    const { generations, toClose } = updateGenerationLease(
      s.generations,
      s.activeGenerationId,
      "retire",
    );
    return [
      Option.map(toClose, wrapGenerationClose),
      { ...s, generations },
    ] as const;
  });

  const markStopped = Ref.update(stateRef, (s) => ({
    ...s,
    phase: "stopped" as const,
    cleanupCompleted: true,
  }));

  const markCleanupFailed = Ref.update(stateRef, (s) => ({
    ...s,
    cleanupFailed: true,
  }));

  const stopSnapshot = Ref.get(stateRef).pipe(
    Effect.map((s) => ({
      activeDispatches: s.activeDispatches,
      pendingServices: s.openServices.size,
      pendingGenerations: s.openGenerations.size,
      reloadPending: Option.isSome(s.reloadFiber),
      cleanupCompleted: s.cleanupCompleted,
      cleanupFailed: s.cleanupFailed,
    })),
  );

  return {
    nextInstanceId,
    registerInitialService,
    registerStagedService,
    markStagedStartDone,
    markServiceFailed,
    markServiceClosed,
    admitEvent,
    finishDispatch,
    acquireRunLease,
    releaseRunLease,
    canLaunchRun: Ref.get(stateRef).pipe(
      Effect.map((s) => s.phase === "running"),
    ),
    beginReload,
    endReload,
    commitReload: (options: {
      readonly candidate: Generation;
      readonly unchanged: ReadonlyMap<string, LiveService>;
      readonly stagedInstances: ReadonlyArray<LiveService>;
    }) =>
      Ref.modify(stateRef, (s) => applyCommitReload(s, options)).pipe(
        Effect.map((result) =>
          result.committed
            ? {
                ...result,
                oldGenToClose: Option.map(
                  result.oldGenToClose,
                  wrapGenerationClose,
                ),
              }
            : result,
        ),
      ),
    abortStaged,
    beginStop,
    finishStopWait,
    retireActiveGeneration,
    markStopped,
    markCleanupFailed,
    stopSnapshot,
    awaitDispatchesDrained: awaitDrain(
      stateRef,
      (s) => s.activeDispatches === 0,
      (s, waiter) => ({
        ...s,
        dispatchDrainWaiters: [...s.dispatchDrainWaiters, waiter],
      }),
    ),
    awaitOpenServicesDrained: awaitDrain(
      stateRef,
      (s) => s.openServices.size === 0,
      (s, waiter) => ({
        ...s,
        openServicesDrainWaiters: [...s.openServicesDrainWaiters, waiter],
      }),
    ),
    awaitOpenGenerationsDrained: awaitDrain(
      stateRef,
      (s) => s.openGenerations.size === 0,
      (s, waiter) => ({
        ...s,
        openGenerationsDrainWaiters: [...s.openGenerationsDrainWaiters, waiter],
      }),
    ),
    statusMeta: Ref.get(stateRef).pipe(
      Effect.map((s) => ({
        generationId: s.activeGenerationId,
        services: Array.from(s.services.values()),
      })),
    ),
    currentServicesMap: Ref.get(stateRef).pipe(Effect.map((s) => s.services)),
    openServicesList: Ref.get(stateRef).pipe(
      Effect.map((s) => Array.from(s.openServices.values())),
    ),
    nextGenerationId: Ref.get(stateRef).pipe(
      Effect.map((s) => s.activeGenerationId + 1),
    ),
  };
});

/** Type of the daemon coordinator returned by `makeCoordinator`. */
export type Coordinator = Effect.Success<ReturnType<typeof makeCoordinator>>;
