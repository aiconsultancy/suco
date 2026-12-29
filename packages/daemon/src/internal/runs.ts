import { Duration, Effect, Exit, Fiber, Option, Ref } from "effect";
import type { ActiveRunInfo, CancelResult, OverlapPolicy } from "../schemas.ts";

/** Bound recent-finished IDs so `cancel` distinguishes finished vs unknown without unbounded growth. */
const MAX_FINISHED_HISTORY = 256;

/** Active run record owned by the daemon runtime. */
export interface ActiveRunEntry {
  readonly info: ActiveRunInfo;
  readonly fiber: Fiber.Fiber<void, never>;
  readonly generationId: number;
}

/** Opaque token representing an atomic overlap reservation held before a run activates. */
export interface RunReservation {
  readonly id: number;
  readonly trigger: string;
}

interface RegistryState {
  readonly nextReservationId: number;
  readonly active: ReadonlyMap<string, ActiveRunEntry>;
  readonly reservations: ReadonlyMap<number, string>;
  readonly finished: ReadonlyArray<string>;
}

const makeEmptyState = (): RegistryState => ({
  nextReservationId: 1,
  active: new Map(),
  reservations: new Map(),
  finished: [],
});

const rememberFinished = (
  finished: ReadonlyArray<string>,
  runId: string,
): ReadonlyArray<string> => {
  const next = [...finished, runId];
  return next.length > MAX_FINISHED_HISTORY
    ? next.slice(next.length - MAX_FINISHED_HISTORY)
    : next;
};

const isTriggerBusy = (state: RegistryState, trigger: string): boolean => {
  for (const entry of state.active.values()) {
    if (entry.info.trigger === trigger) {
      return true;
    }
  }
  for (const reservedTrigger of state.reservations.values()) {
    if (reservedTrigger === trigger) {
      return true;
    }
  }
  return false;
};

/** In-memory active run registry backed by an Effect `Ref`. */
export interface RunRegistry {
  readonly tryReserve: (
    trigger: string,
    overlap: OverlapPolicy,
  ) => Effect.Effect<Option.Option<RunReservation>>;
  readonly releaseReservation: (
    reservation: RunReservation,
  ) => Effect.Effect<void>;
  readonly activate: (
    reservation: RunReservation,
    entry: ActiveRunEntry,
  ) => Effect.Effect<void>;
  readonly complete: (runId: string) => Effect.Effect<void>;
  readonly list: Effect.Effect<ReadonlyArray<ActiveRunInfo>>;
  readonly hasActiveForTrigger: (trigger: string) => Effect.Effect<boolean>;
  readonly activeCountForGeneration: (
    generationId: number,
  ) => Effect.Effect<number>;
  readonly cancel: (runId: string) => Effect.Effect<CancelResult>;
  readonly interruptAll: (timeout: Duration.Input) => Effect.Effect<{
    readonly remaining: number;
    readonly timedOut: boolean;
  }>;
}

/** Create a fresh `RunRegistry` owning active run fibers, atomic overlap reservations, and cancellation state. */
export const makeRunRegistry = Effect.gen(function* () {
  const state = yield* Ref.make<RegistryState>(makeEmptyState());

  const tryReserve = (
    trigger: string,
    overlap: OverlapPolicy,
  ): Effect.Effect<Option.Option<RunReservation>> =>
    Ref.modify(state, (current) => {
      if (overlap === "skip" && isTriggerBusy(current, trigger)) {
        return [Option.none<RunReservation>(), current] as const;
      }
      const id = current.nextReservationId;
      const reservations = new Map(current.reservations);
      reservations.set(id, trigger);
      return [
        Option.some<RunReservation>({ id, trigger }),
        {
          ...current,
          nextReservationId: id + 1,
          reservations,
        },
      ] as const;
    });

  const releaseReservation = (reservation: RunReservation) =>
    Ref.update(state, (current) => {
      if (!current.reservations.has(reservation.id)) {
        return current;
      }
      const reservations = new Map(current.reservations);
      reservations.delete(reservation.id);
      return { ...current, reservations };
    });

  const activate = (reservation: RunReservation, entry: ActiveRunEntry) =>
    Ref.update(state, (current) => {
      const reservations = new Map(current.reservations);
      reservations.delete(reservation.id);
      const active = new Map(current.active);
      active.set(entry.info.runId, entry);
      return { ...current, reservations, active };
    });

  const complete = (runId: string) =>
    Ref.update(state, (current) => {
      if (!current.active.has(runId)) {
        return current;
      }
      const active = new Map(current.active);
      active.delete(runId);
      return {
        ...current,
        active,
        finished: rememberFinished(current.finished, runId),
      };
    });

  const list = Ref.get(state).pipe(
    Effect.map((current) =>
      Array.from(current.active.values(), (entry) => entry.info),
    ),
  );

  const hasActiveForTrigger = (trigger: string) =>
    Ref.get(state).pipe(
      Effect.map((current) => isTriggerBusy(current, trigger)),
    );

  const activeCountForGeneration = (generationId: number) =>
    Ref.get(state).pipe(
      Effect.map(
        (current) =>
          Array.from(current.active.values()).filter(
            (entry) => entry.generationId === generationId,
          ).length,
      ),
    );

  const cancel = Effect.fn("DaemonRuns.cancel")(function* (
    runId: string,
  ): Effect.fn.Return<CancelResult> {
    const current = yield* Ref.get(state);
    const entry = current.active.get(runId);
    if (entry === undefined) {
      return {
        runId,
        status: current.finished.includes(runId)
          ? "already_finished"
          : "not_found",
      };
    }
    // `Fiber.interrupt` awaits fiber finalizers (including `RunLog` end write and `complete`).
    yield* Fiber.interrupt(entry.fiber);
    const exit = yield* Fiber.await(entry.fiber);
    return {
      runId,
      status: Exit.hasInterrupts(exit) ? "cancelled" : "already_finished",
    };
  });

  const interruptAll = Effect.fn("DaemonRuns.interruptAll")(function* (
    timeout: Duration.Input,
  ): Effect.fn.Return<{
    readonly remaining: number;
    readonly timedOut: boolean;
  }> {
    const entries = Array.from((yield* Ref.get(state)).active.values());
    if (entries.length === 0) {
      return { remaining: 0, timedOut: false };
    }
    const completed = yield* Effect.forEach(
      entries,
      (entry) => Fiber.interrupt(entry.fiber),
      { concurrency: "unbounded", discard: true },
    ).pipe(Effect.timeoutOption(timeout));
    const remaining = (yield* Ref.get(state)).active.size;
    return { remaining, timedOut: Option.isNone(completed) };
  });

  const registry: RunRegistry = {
    tryReserve,
    releaseReservation,
    activate,
    complete,
    list,
    hasActiveForTrigger,
    activeCountForGeneration,
    cancel,
    interruptAll,
  };
  return registry;
});
