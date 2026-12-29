import { type Deferred, type Fiber, Option, type Schema } from "effect";
import type { DaemonReloadFailed } from "../errors.ts";
import type { Generation } from "./dispatch.ts";
import type { LiveService } from "./service-instance.ts";

/** Overall lifecycle phase of the daemon supervisor. */
export type CoordinatorPhase = "running" | "stopping" | "stopped";

/** Resolution for background emissions from a staged service awaiting reload handover. */
export type HandoverOutcome = "committed" | "aborted";

/** Outcome of `suco daemon restart` hot configuration reload. */
export interface ReloadResult {
  readonly reloaded: true;
  readonly generation: number;
}

/** Outcome of graceful bounded daemon shutdown. */
export interface StopResult {
  readonly stopped: boolean;
  readonly timedOut: boolean;
  readonly pendingRuns: number;
  readonly pendingServices: number;
  readonly reason?: string | undefined;
}

/** One event retained while its emitting service instance is staged during reload. */
export interface StagedEntry {
  readonly instance: LiveService;
  readonly eventType: string;
  readonly payload: Schema.Json;
  readonly done: Deferred.Deferred<void, never>;
}

export type ReloadFiber = Fiber.Fiber<ReloadResult, DaemonReloadFailed>;
export type Signal = Deferred.Deferred<void, never>;
export type StopSignal = Deferred.Deferred<StopResult, never>;
export type HandoverSignal = Deferred.Deferred<HandoverOutcome, never>;

export interface GenerationLease {
  readonly generation: Generation;
  readonly active: number;
  readonly retired: boolean;
}

export interface StagedRegistration {
  readonly handover: HandoverSignal;
  readonly startDone: boolean;
}

export interface CoordinatorState {
  readonly nextInstanceId: number;
  readonly phase: CoordinatorPhase;
  readonly activeGenerationId: number;
  readonly generations: ReadonlyMap<number, GenerationLease>;
  readonly openGenerations: ReadonlySet<number>;
  readonly services: ReadonlyMap<string, LiveService>;
  readonly activeServiceIds: ReadonlySet<number>;
  readonly openServices: ReadonlyMap<number, LiveService>;
  readonly staged: ReadonlyMap<number, StagedRegistration>;
  readonly stagedEvents: ReadonlyArray<StagedEntry>;
  readonly activeDispatches: number;
  readonly dispatchDrainWaiters: ReadonlyArray<Signal>;
  readonly openServicesDrainWaiters: ReadonlyArray<Signal>;
  readonly openGenerationsDrainWaiters: ReadonlyArray<Signal>;
  readonly reloadFiber: Option.Option<ReloadFiber>;
  readonly cleanupDone: Option.Option<Signal>;
  readonly cleanupCompleted: boolean;
  readonly cleanupFailed: boolean;
  readonly activeStopWait: Option.Option<StopSignal>;
}

/** Atomic admission decision for an event emitted by a service instance. */
export type EventAdmission =
  | { readonly kind: "closed" }
  | { readonly kind: "rejected" }
  | { readonly kind: "admitted"; readonly generation: Generation }
  | {
      readonly kind: "staged";
      readonly handover: HandoverSignal;
      readonly done: Signal;
    };

/** Atomic outcome of attempting to commit a staged reload generation. */
export type CommitReloadResult =
  | { readonly committed: false; readonly reason: string }
  | {
      readonly committed: true;
      readonly eventsToFlush: ReadonlyArray<StagedEntry>;
      readonly oldGenToClose: Option.Option<Generation>;
    };

/** Atomic outcome of initiating or joining a daemon shutdown. */
export type BeginStopResult =
  | { readonly kind: "already_stopped"; readonly cleanupFailed: boolean }
  | { readonly kind: "join_wait"; readonly deferred: StopSignal }
  | {
      readonly kind: "owner";
      readonly isCleanupOwner: boolean;
      readonly cleanupDone: Signal;
      readonly waitDeferred: StopSignal;
      readonly reloadFiber: Option.Option<ReloadFiber>;
    };

export const EMPTY_SIGNALS: ReadonlyArray<Signal> = [];

export const updateGenerationLease = (
  generations: ReadonlyMap<number, GenerationLease>,
  generationId: number,
  mode: "decrement" | "retire",
) => {
  const lease = generations.get(generationId);
  if (lease === undefined) {
    return { generations, toClose: Option.none<Generation>() };
  }
  const nextActive =
    mode === "decrement" ? Math.max(0, lease.active - 1) : lease.active;
  const nextRetired = mode === "retire" ? true : lease.retired;
  const shouldClose =
    mode === "retire"
      ? !lease.retired && nextActive === 0
      : nextRetired && nextActive === 0;
  const nextMap = new Map(generations);
  if (shouldClose) {
    nextMap.delete(generationId);
    return { generations: nextMap, toClose: Option.some(lease.generation) };
  }
  nextMap.set(generationId, {
    ...lease,
    active: nextActive,
    retired: nextRetired,
  });
  return { generations: nextMap, toClose: Option.none<Generation>() };
};

export const applyCommitReload = (
  s: CoordinatorState,
  options: {
    readonly candidate: Generation;
    readonly unchanged: ReadonlyMap<string, LiveService>;
    readonly stagedInstances: ReadonlyArray<LiveService>;
  },
): readonly [CommitReloadResult, CoordinatorState] => {
  if (s.phase !== "running") {
    return [{ committed: false, reason: "Daemon is shutting down." }, s];
  }
  const failedStaged = options.stagedInstances.find(
    (instance) => !s.staged.has(instance.id),
  );
  if (failedStaged !== undefined) {
    return [
      {
        committed: false,
        reason: `service "${failedStaged.name}" failed before reload commit.`,
      },
      s,
    ];
  }
  const stagedIdSet = new Set(options.stagedInstances.map((i) => i.id));
  const nextServices = new Map(options.unchanged);
  const nextActiveServiceIds = new Set<number>();
  for (const instance of options.unchanged.values()) {
    if (s.activeServiceIds.has(instance.id)) {
      nextActiveServiceIds.add(instance.id);
    }
  }
  for (const instance of options.stagedInstances) {
    nextServices.set(instance.name, instance);
    nextActiveServiceIds.add(instance.id);
  }
  const eventsToFlush = s.stagedEvents.filter((entry) =>
    stagedIdSet.has(entry.instance.id),
  );
  const remainingStagedEvents = s.stagedEvents.filter(
    (entry) => !stagedIdSet.has(entry.instance.id),
  );
  const nextStaged = new Map(s.staged);
  for (const id of stagedIdSet) {
    nextStaged.delete(id);
  }
  const { generations: afterRetire, toClose: oldGenToClose } =
    updateGenerationLease(s.generations, s.activeGenerationId, "retire");
  const nextGenerations = new Map(afterRetire).set(options.candidate.id, {
    generation: options.candidate,
    active: eventsToFlush.length,
    retired: false,
  });
  return [
    { committed: true, eventsToFlush, oldGenToClose },
    {
      ...s,
      activeGenerationId: options.candidate.id,
      generations: nextGenerations,
      openGenerations: new Set(s.openGenerations).add(options.candidate.id),
      services: nextServices,
      activeServiceIds: nextActiveServiceIds,
      staged: nextStaged,
      stagedEvents: remainingStagedEvents,
      activeDispatches: s.activeDispatches + eventsToFlush.length,
    },
  ];
};

export const applyBeginStop = (
  s: CoordinatorState,
  freshCleanupDone: Signal,
  freshWaitDeferred: StopSignal,
): readonly [BeginStopResult, CoordinatorState] => {
  if (s.cleanupCompleted) {
    return [{ kind: "already_stopped", cleanupFailed: s.cleanupFailed }, s];
  }
  if (Option.isSome(s.activeStopWait)) {
    return [{ kind: "join_wait", deferred: s.activeStopWait.value }, s];
  }
  const isCleanupOwner = Option.isNone(s.cleanupDone);
  const cleanupDone = Option.isSome(s.cleanupDone)
    ? s.cleanupDone.value
    : freshCleanupDone;
  return [
    {
      kind: "owner",
      isCleanupOwner,
      cleanupDone,
      waitDeferred: freshWaitDeferred,
      reloadFiber: s.reloadFiber,
    },
    {
      ...s,
      phase: "stopping",
      activeServiceIds: new Set<number>(),
      cleanupDone: Option.some(cleanupDone),
      activeStopWait: Option.some(freshWaitDeferred),
    },
  ];
};
