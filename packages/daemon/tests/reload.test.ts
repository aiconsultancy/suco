import { expect, test } from "bun:test";
import { Deferred, Effect, Exit, Fiber, Layer, Ref, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Ability } from "suco";
import { Catalogue } from "suco/catalogue";
import { memoryHistoryLayer } from "suco/local";
import { EventService, EventServiceFailed } from "suco/services";
import { memoryStatesLayer } from "suco/state";
import {
  type DaemonConfig,
  DaemonConfigInvalid,
  DaemonConfigSource,
  DaemonServiceLoader,
  DaemonTargetResolver,
  DaemonTargetUnavailable,
  type GenerationTargets,
  makeDaemonRuntime,
} from "../src/index.ts";

interface TickHandle {
  readonly emit: (seq: string) => Effect.Effect<void>;
  readonly fail: (reason: string) => Effect.Effect<void>;
}

const requireDefined = <A>(value: A | undefined, label: string): A => {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
};

const waitUntil = (
  predicate: Effect.Effect<boolean>,
  attempts = 200,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let i = 0; i < attempts; i += 1) {
      if (yield* predicate) {
        return;
      }
      yield* Effect.yieldNow;
    }
  });

const waitRef = <A>(
  ref: Ref.Ref<A>,
  check: (value: A) => boolean,
): Effect.Effect<void> => waitUntil(ref.pipe(Ref.get, Effect.map(check)));

const baseInfraLayer = Layer.mergeAll(
  memoryHistoryLayer(1_000_000),
  memoryStatesLayer,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

const makeReloadService = (state: {
  readonly starts: Ref.Ref<number>;
  readonly cleanups: Ref.Ref<number>;
  readonly handleRef: Ref.Ref<TickHandle | undefined>;
}) =>
  EventService("reload-src", {
    description: "Configurable service for hot reload tests",
    config: {
      version: Schema.String,
      failOnStart: Schema.optionalKey(Schema.Boolean),
    },
    events: {
      tick: {
        seq: Schema.String,
      },
    },
  }).implement(
    Effect.fnUntraced(function* (config, runtime) {
      yield* Effect.acquireRelease(
        Ref.update(state.starts, (n) => n + 1),
        () => Ref.update(state.cleanups, (n) => n + 1),
      );
      if (config.failOnStart === true) {
        return yield* EventServiceFailed.make({
          service: "reload-src",
          reason: `cannot take over version ${config.version}`,
        });
      }
      yield* Ref.set(state.handleRef, {
        emit: (seq) => runtime.emit("tick", { seq }),
        fail: (reason) => runtime.fail(reason).pipe(Effect.ignore),
      });
    }),
  );

test("suco daemon restart keeps unchanged service listening, preserves active run & overlap, defers old scope release, and applies new mapping", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const gate1 = yield* Deferred.make<void>();
      const started1 = yield* Deferred.make<void>();
      const received = yield* Ref.make<ReadonlyArray<string>>([]);
      const scopesOpened = yield* Ref.make(0);
      const scopesClosed = yield* Ref.make(0);
      const starts = yield* Ref.make(0);
      const cleanups = yield* Ref.make(0);
      const handleRef = yield* Ref.make<TickHandle | undefined>(undefined);

      const Work = Ability("reload-job", {
        description: "Job that blocks on first run",
        effect: "reads",
        input: { label: Schema.String, seq: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ label, seq }) =>
          Effect.gen(function* () {
            yield* Ref.update(received, (items) => [
              ...items,
              `${label}:${seq}`,
            ]);
            if (seq === "1") {
              yield* Deferred.succeed(started1, undefined);
              yield* Deferred.await(gate1);
            }
            return { ok: true };
          }),
        ),
      );

      const svc = makeReloadService({ starts, cleanups, handleRef });
      const configRef = yield* Ref.make<DaemonConfig>({
        services: {
          src: { service: "reload-src", config: { version: "1" } },
        },
        triggers: {
          job: {
            service: "src",
            event: "tick",
            target: "reload-job",
            input: { label: "v1", seq: "$event.seq" },
          },
        },
      });

      const catalogueLayer = Catalogue.layer([Work]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const trackingResolver = Layer.effect(
        DaemonTargetResolver,
        Effect.gen(function* () {
          const catalogue = yield* Catalogue;
          return DaemonTargetResolver.of({
            prepare: () =>
              Effect.acquireRelease(
                Ref.update(scopesOpened, (n) => n + 1),
                () => Ref.update(scopesClosed, (n) => n + 1),
              ).pipe(
                Effect.as<GenerationTargets>({
                  resolve: (trigger, target) =>
                    catalogue.get(target).pipe(
                      Effect.mapError((error) =>
                        DaemonTargetUnavailable.make({
                          trigger,
                          target,
                          reason: error.message,
                        }),
                      ),
                    ),
                  verifyTrust: () => Effect.void,
                }),
              ),
          });
        }),
      ).pipe(Layer.provide(catalogueLayer));

      const layer = Layer.mergeAll(
        catalogueLayer,
        trackingResolver,
        Layer.succeed(
          DaemonConfigSource,
          DaemonConfigSource.of({ read: Ref.get(configRef) }),
        ),
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: svc, digest: "d1" }),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          const rt = requireDefined(yield* Ref.get(handleRef), "rt");

          yield* rt.emit("1");
          yield* Deferred.await(started1);
          const beforeRuns = yield* runtime.runs;
          expect(beforeRuns.length).toBe(1);
          const run1Id = requireDefined(beforeRuns[0], "beforeRuns[0]").runId;

          yield* Ref.set(configRef, {
            services: {
              src: { service: "reload-src", config: { version: "1" } },
            },
            triggers: {
              job: {
                service: "src",
                event: "tick",
                target: "reload-job",
                input: { label: "v2", seq: "$event.seq" },
              },
            },
          });

          const reloaded = yield* runtime.reload;
          expect(reloaded).toEqual({ reloaded: true, generation: 2 });

          expect(yield* Ref.get(starts)).toBe(1);
          expect(yield* Ref.get(cleanups)).toBe(0);
          expect(yield* Ref.get(scopesOpened)).toBe(2);
          expect(yield* Ref.get(scopesClosed)).toBe(0);
          expect((yield* runtime.runs)[0]?.runId).toBe(run1Id);

          yield* rt.emit("2");
          yield* Effect.yieldNow;
          expect(yield* Ref.get(received)).toEqual(["v1:1"]);

          yield* Deferred.succeed(gate1, undefined);
          yield* waitRef(scopesClosed, (n) => n === 1);
          expect(yield* Ref.get(scopesClosed)).toBe(1);

          yield* rt.emit("3");
          yield* waitRef(received, (items) => items.length === 2);
          yield* waitUntil(
            runtime.runs.pipe(Effect.map((list) => list.length === 0)),
          );
          expect(yield* Ref.get(received)).toEqual(["v1:1", "v2:3"]);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("failed reload (invalid config or replacement startup failure) rolls back and keeps active service and run intact", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const gate1 = yield* Deferred.make<void>();
      const started1 = yield* Deferred.make<void>();
      const received = yield* Ref.make<ReadonlyArray<string>>([]);
      const starts = yield* Ref.make(0);
      const cleanups = yield* Ref.make(0);
      const handleRef = yield* Ref.make<TickHandle | undefined>(undefined);

      const Work = Ability("stay-alive", {
        description: "Test rollback preservation",
        effect: "reads",
        input: { seq: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ seq }) =>
          Effect.gen(function* () {
            yield* Ref.update(received, (list) => [...list, seq]);
            if (seq === "hold") {
              yield* Deferred.succeed(started1, undefined);
              yield* Deferred.await(gate1);
            }
            return { ok: true };
          }),
        ),
      );

      const svc = makeReloadService({ starts, cleanups, handleRef });
      const modeRef = yield* Ref.make<"valid" | "bad-config" | "bad-service">(
        "valid",
      );

      const configSource = Layer.succeed(
        DaemonConfigSource,
        DaemonConfigSource.of({
          read: Ref.get(modeRef).pipe(
            Effect.flatMap((mode) => {
              if (mode === "bad-config") {
                return Effect.fail(
                  DaemonConfigInvalid.make({
                    problems: ["triggers.job.target: invalid syntax"],
                  }),
                );
              }
              if (mode === "bad-service") {
                return Effect.succeed<DaemonConfig>({
                  services: {
                    src: {
                      service: "reload-src",
                      config: { version: "2", failOnStart: true },
                    },
                  },
                  triggers: {
                    job: {
                      service: "src",
                      event: "tick",
                      target: "stay-alive",
                      input: { seq: "$event.seq" },
                      overlap: "allow",
                    },
                  },
                });
              }
              return Effect.succeed<DaemonConfig>({
                services: {
                  src: { service: "reload-src", config: { version: "1" } },
                },
                triggers: {
                  job: {
                    service: "src",
                    event: "tick",
                    target: "stay-alive",
                    input: { seq: "$event.seq" },
                    overlap: "allow",
                  },
                },
              });
            }),
          ),
        }),
      );

      const catalogueLayer = Catalogue.layer([Work]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const layer = Layer.mergeAll(
        catalogueLayer,
        configSource,
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: svc, digest: "d1" }),
        ),
        DaemonTargetResolver.layerFromCatalogue.pipe(
          Layer.provide(catalogueLayer),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          const originalRt = requireDefined(
            yield* Ref.get(handleRef),
            "originalRt",
          );

          yield* originalRt.emit("hold");
          yield* Deferred.await(started1);
          const run1Id = requireDefined(
            (yield* runtime.runs)[0],
            "active run",
          ).runId;

          yield* Ref.set(modeRef, "bad-config");
          const r1 = yield* Effect.result(runtime.reload);
          expect(r1._tag).toBe("Failure");

          yield* Ref.set(modeRef, "bad-service");
          const r2 = yield* Effect.result(runtime.reload);
          expect(r2._tag).toBe("Failure");
          expect(yield* Ref.get(starts)).toBe(2);
          expect(yield* Ref.get(cleanups)).toBe(1);

          yield* originalRt.emit("after-rollback");
          yield* waitRef(received, (list) => list.length === 2);
          expect(yield* Ref.get(received)).toEqual(["hold", "after-rollback"]);

          const cancelled = yield* runtime.cancel(run1Id);
          expect(cancelled).toEqual({ runId: run1Id, status: "cancelled" });
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("reload interrupts staged pre-start emissions without deadlock, retains post-start emissions until commit, and drops nothing silently on rollback", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const received = yield* Ref.make<ReadonlyArray<string>>([]);
      const startEmitExits = yield* Ref.make<ReadonlyArray<Exit.Exit<void>>>(
        [],
      );
      const starts = yield* Ref.make(0);
      const cleanups = yield* Ref.make(0);
      const handles = yield* Ref.make<ReadonlyArray<TickHandle>>([]);
      const gateEntered = yield* Deferred.make<void>();
      const gateRelease = yield* Deferred.make<void>();
      const gateShouldFail = yield* Ref.make(false);

      const Work = Ability("swap-job", {
        description: "Capture sequence values",
        effect: "reads",
        input: { gen: Schema.String, seq: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ gen, seq }) =>
          Ref.update(received, (items) => [...items, `${gen}:${seq}`]).pipe(
            Effect.as({ ok: true }),
          ),
        ),
      );

      const Swappable = EventService("swap-src", {
        description:
          "Service emitting synchronously during start and exposing handle for post-start emissions",
        config: { version: Schema.String },
        events: { tick: { seq: Schema.String } },
      }).implement(
        Effect.fnUntraced(function* (config, runtime) {
          yield* Effect.acquireRelease(
            Ref.update(starts, (n) => n + 1),
            () => Ref.update(cleanups, (n) => n + 1),
          );
          if (config.version !== "1") {
            // Synchronous pre-start emission must not deadlock and must be interrupted rather than silently accepted.
            const emitExit = yield* Effect.exit(
              runtime.emit("tick", { seq: `in-start-${config.version}` }),
            );
            yield* Ref.update(startEmitExits, (list) => [...list, emitExit]);
          }
          yield* Ref.update(handles, (list) => [
            ...list,
            {
              emit: (seq) => runtime.emit("tick", { seq }),
              fail: (reason) => runtime.fail(reason).pipe(Effect.ignore),
            },
          ]);
        }),
      );

      const GateService = EventService("gate-svc", {
        description: "Holds reload in staging until released",
        config: { round: Schema.optionalKey(Schema.String) },
        events: {},
      }).implement(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(gateEntered, undefined);
          yield* Deferred.await(gateRelease);
          if (yield* Ref.get(gateShouldFail)) {
            return yield* EventServiceFailed.make({
              service: "gate-svc",
              reason: "gate rejected reload",
            });
          }
        }),
      );

      const configRef = yield* Ref.make<DaemonConfig>({
        services: {
          src: { service: "swap-src", config: { version: "1" } },
        },
        triggers: {
          job: {
            service: "src",
            event: "tick",
            target: "swap-job",
            input: { gen: "g1", seq: "$event.seq" },
            overlap: "allow",
          },
        },
      });

      const catalogueLayer = Catalogue.layer([Work]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const layer = Layer.mergeAll(
        catalogueLayer,
        Layer.succeed(
          DaemonConfigSource,
          DaemonConfigSource.of({ read: Ref.get(configRef) }),
        ),
        DaemonServiceLoader.layerWithExternal((type) =>
          Effect.succeed(
            type === "swap-src"
              ? { implementation: Swappable, digest: "d1" }
              : { implementation: GateService, digest: "g1" },
          ),
        ),
        DaemonTargetResolver.layerFromCatalogue.pipe(
          Layer.provide(catalogueLayer),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();

          // Phase 1: Reload to v2 + gate-svc that COMMITS.
          yield* Ref.set(configRef, {
            services: {
              src: { service: "swap-src", config: { version: "2" } },
              gate: { service: "gate-svc", config: {} },
            },
            triggers: {
              job: {
                service: "src",
                event: "tick",
                target: "swap-job",
                input: { gen: "g2", seq: "$event.seq" },
                overlap: "allow",
              },
            },
          });

          const reload1 = yield* Effect.forkChild(runtime.reload);
          yield* Deferred.await(gateEntered);
          yield* waitRef(handles, (list) => list.length === 2);

          // Pre-start emission was explicitly interrupted instead of silently accepted or deadlocked.
          const v2StartExits = yield* Ref.get(startEmitExits);
          expect(v2StartExits.length).toBe(1);
          expect(
            Exit.hasInterrupts(
              requireDefined(v2StartExits[0], "v2StartExits[0]"),
            ),
          ).toBe(true);
          expect(yield* Ref.get(received)).toEqual([]);

          // Post-start staged emission from v2 while gate-svc is still starting.
          const v2Handle = requireDefined((yield* Ref.get(handles))[1], "v2");
          const stagedBgEmit = yield* Effect.forkChild(
            v2Handle.emit("after-start-2"),
          );
          yield* Effect.yieldNow;
          expect(yield* Ref.get(received)).toEqual([]);

          // Release gate -> reload commits and flushes the post-start staged emission through g2.
          yield* Deferred.succeed(gateRelease, undefined);
          const reloaded = yield* Fiber.join(reload1);
          expect(reloaded).toEqual({ reloaded: true, generation: 2 });
          yield* Fiber.join(stagedBgEmit);

          // Retired v1 intake is closed; live v2 intake works.
          const [oldRt, newRt] = yield* Ref.get(handles);
          yield* requireDefined(oldRt, "oldRt").emit("from-old");
          yield* requireDefined(newRt, "newRt").emit("from-new");
          yield* waitRef(received, (list) => list.length === 2);
          yield* waitUntil(
            runtime.runs.pipe(Effect.map((list) => list.length === 0)),
          );
          expect(yield* Ref.get(received)).toEqual([
            "g2:after-start-2",
            "g2:from-new",
          ]);
          expect(yield* Ref.get(cleanups)).toBe(1);

          // Phase 2: Reload to v3 where gate-svc FAILS -> pre-start emission is interrupted and nothing leaks into g2.
          yield* Ref.set(gateShouldFail, true);
          yield* Ref.set(configRef, {
            services: {
              src: { service: "swap-src", config: { version: "3" } },
              gate: { service: "gate-svc", config: { round: "2" } },
            },
            triggers: {
              job: {
                service: "src",
                event: "tick",
                target: "swap-job",
                input: { gen: "g3", seq: "$event.seq" },
                overlap: "allow",
              },
            },
          });
          const failedReload = yield* Effect.result(runtime.reload);
          expect(failedReload._tag).toBe("Failure");
          const allStartExits = yield* Ref.get(startEmitExits);
          expect(allStartExits.length).toBe(2);
          expect(
            Exit.hasInterrupts(
              requireDefined(allStartExits[1], "allStartExits[1]"),
            ),
          ).toBe(true);
          expect(yield* Ref.get(received)).toEqual([
            "g2:after-start-2",
            "g2:from-new",
          ]);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("post-start staged emission is explicitly interrupted when reload rolls back", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const received = yield* Ref.make<ReadonlyArray<string>>([]);
      const handles = yield* Ref.make<ReadonlyArray<TickHandle>>([]);
      const gateEntered = yield* Deferred.make<void>();
      const gateFailNow = yield* Deferred.make<void>();

      const Work = Ability("rb-job", {
        description: "Capture seq",
        effect: "reads",
        input: { seq: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ seq }) =>
          Ref.update(received, (list) => [...list, seq]).pipe(
            Effect.as({ ok: true }),
          ),
        ),
      );

      const StagedEmitter = EventService("rb-src", {
        description: "Emits via handle",
        config: { version: Schema.String },
        events: { tick: { seq: Schema.String } },
      }).implement(
        Effect.fnUntraced(function* (_config, runtime) {
          yield* Ref.update(handles, (list) => [
            ...list,
            {
              emit: (seq) => runtime.emit("tick", { seq }),
              fail: (reason) => runtime.fail(reason).pipe(Effect.ignore),
            },
          ]);
        }),
      );

      const FailingPeer = EventService("rb-fail-peer", {
        description: "Blocks until told to fail",
        config: {},
        events: {},
      }).implement(() =>
        Deferred.succeed(gateEntered, undefined).pipe(
          Effect.andThen(Deferred.await(gateFailNow)),
          Effect.andThen(
            EventServiceFailed.make({
              service: "rb-fail-peer",
              reason: "peer failed during staging",
            }),
          ),
        ),
      );

      const configRef = yield* Ref.make<DaemonConfig>({
        services: { src: { service: "rb-src", config: { version: "1" } } },
        triggers: {
          job: {
            service: "src",
            event: "tick",
            target: "rb-job",
            input: { seq: "$event.seq" },
          },
        },
      });

      const catalogueLayer = Catalogue.layer([Work]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const layer = Layer.mergeAll(
        catalogueLayer,
        Layer.succeed(
          DaemonConfigSource,
          DaemonConfigSource.of({ read: Ref.get(configRef) }),
        ),
        DaemonServiceLoader.layerWithExternal((type) =>
          Effect.succeed(
            type === "rb-src"
              ? { implementation: StagedEmitter, digest: "r1" }
              : { implementation: FailingPeer, digest: "f1" },
          ),
        ),
        DaemonTargetResolver.layerFromCatalogue.pipe(
          Layer.provide(catalogueLayer),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();

          yield* Ref.set(configRef, {
            services: {
              src: { service: "rb-src", config: { version: "2" } },
              peer: { service: "rb-fail-peer", config: {} },
            },
            triggers: {
              job: {
                service: "src",
                event: "tick",
                target: "rb-job",
                input: { seq: "$event.seq" },
              },
            },
          });

          const reloadFiber = yield* Effect.forkChild(runtime.reload);
          yield* Deferred.await(gateEntered);
          yield* waitRef(handles, (list) => list.length === 2);

          const stagedHandle = requireDefined(
            (yield* Ref.get(handles))[1],
            "stagedHandle",
          );
          const emitFiber = yield* Effect.forkChild(
            stagedHandle.emit("must-not-silently-succeed"),
          );
          yield* Effect.yieldNow;

          // Trigger rollback via peer failure.
          yield* Deferred.succeed(gateFailNow, undefined);
          const reloadRes = yield* Fiber.await(reloadFiber);
          expect(Exit.isFailure(reloadRes)).toBe(true);

          // Staged emission MUST exit with interruption, never silently succeed.
          const emitExit = yield* Fiber.await(emitFiber);
          expect(Exit.hasInterrupts(emitExit)).toBe(true);
          expect(yield* Ref.get(received)).toEqual([]);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("event holds generation lease across async dispatch yield while reload commits, so accepted run survives until completion", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const trustEntered = yield* Deferred.make<void>();
      const trustRelease = yield* Deferred.make<void>();
      const runStarted = yield* Deferred.make<void>();
      const runRelease = yield* Deferred.make<void>();
      const gen1Closed = yield* Ref.make(false);
      const gen2Closed = yield* Ref.make(false);
      const sawGen1ClosedDuringRun = yield* Ref.make(false);
      const prepareCount = yield* Ref.make(0);
      const handleRef = yield* Ref.make<TickHandle | undefined>(undefined);

      const LeaseJob = Ability("lease-job", {
        description: "Verify generation scope stays open for entire run",
        effect: "reads",
        input: { seq: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(() =>
          Effect.gen(function* () {
            yield* Deferred.succeed(runStarted, undefined);
            yield* Deferred.await(runRelease);
            const closedNow = yield* Ref.get(gen1Closed);
            yield* Ref.set(sawGen1ClosedDuringRun, closedNow);
            return { ok: true };
          }),
        ),
      );

      const svc = makeReloadService({
        starts: yield* Ref.make(0),
        cleanups: yield* Ref.make(0),
        handleRef,
      });

      const configRef = yield* Ref.make<DaemonConfig>({
        services: { src: { service: "reload-src", config: { version: "1" } } },
        triggers: {
          job: {
            service: "src",
            event: "tick",
            target: "lease-job",
            project: "/tmp/lease-project",
            input: { seq: "$event.seq" },
          },
        },
      });

      const catalogueLayer = Catalogue.layer([LeaseJob]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const trustCheckCount = yield* Ref.make(0);
      const leaseResolver = Layer.effect(
        DaemonTargetResolver,
        Effect.gen(function* () {
          const catalogue = yield* Catalogue;
          return DaemonTargetResolver.of({
            prepare: () =>
              Effect.gen(function* () {
                const genNum = yield* Ref.updateAndGet(
                  prepareCount,
                  (n) => n + 1,
                );
                yield* Effect.addFinalizer(() =>
                  genNum === 1
                    ? Ref.set(gen1Closed, true)
                    : Ref.set(gen2Closed, true),
                );
                const targets: GenerationTargets = {
                  resolve: (trigger, target) =>
                    catalogue.get(target).pipe(
                      Effect.mapError((error) =>
                        DaemonTargetUnavailable.make({
                          trigger,
                          target,
                          reason: error.message,
                        }),
                      ),
                    ),
                  verifyTrust: () =>
                    Effect.gen(function* () {
                      const n = yield* Ref.updateAndGet(
                        trustCheckCount,
                        (c) => c + 1,
                      );
                      // First check is Gen 1 startup; second check is Event 1 dispatch (pause here!).
                      if (genNum === 1 && n === 2) {
                        yield* Deferred.succeed(trustEntered, undefined);
                        yield* Deferred.await(trustRelease);
                      }
                    }),
                };
                return targets;
              }),
          });
        }),
      ).pipe(Layer.provide(catalogueLayer));

      const layer = Layer.mergeAll(
        catalogueLayer,
        leaseResolver,
        Layer.succeed(
          DaemonConfigSource,
          DaemonConfigSource.of({ read: Ref.get(configRef) }),
        ),
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: svc, digest: "d1" }),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          const rt = requireDefined(yield* Ref.get(handleRef), "rt");

          // Start Event 1 dispatch and pause inside Gen 1's async verifyTrust before run starts.
          const emitFiber = yield* Effect.forkChild(rt.emit("1"));
          yield* Deferred.await(trustEntered);

          // Reload to Gen 2 while Event 1 is mid-dispatch (0 active runs yet, only event lease held).
          yield* Ref.set(configRef, {
            services: {
              src: { service: "reload-src", config: { version: "1" } },
            },
            triggers: {
              job: {
                service: "src",
                event: "tick",
                target: "lease-job",
                project: "/tmp/lease-project",
                input: { seq: "v2" },
              },
            },
          });
          const reloaded = yield* runtime.reload;
          expect(reloaded).toEqual({ reloaded: true, generation: 2 });

          // Gen 1 catalogue scope MUST still be open while Event 1 holds its dispatch lease.
          expect(yield* Ref.get(gen1Closed)).toBe(false);

          // Release Event 1's trust check -> run starts and emit fiber exits.
          yield* Deferred.succeed(trustRelease, undefined);
          yield* Fiber.await(emitFiber);
          yield* Deferred.await(runStarted);

          // Gen 1 catalogue scope MUST still be open while Run 1 is active.
          expect(yield* Ref.get(gen1Closed)).toBe(false);

          // Finish Run 1 -> Gen 1 scope closes only after Run 1 completes.
          yield* Deferred.succeed(runRelease, undefined);
          yield* waitRef(gen1Closed, (closed) => closed);
          expect(yield* Ref.get(sawGen1ClosedDuringRun)).toBe(false);
          expect(yield* Ref.get(gen1Closed)).toBe(true);
          expect(yield* Ref.get(gen2Closed)).toBe(false);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("interrupting reload mid-staging cleans up all staged services and candidate catalogue without affecting active generation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const received = yield* Ref.make<ReadonlyArray<string>>([]);
      const v1Cleanups = yield* Ref.make(0);
      const fastOpened = yield* Ref.make(0);
      const fastClosed = yield* Ref.make(0);
      const slowOpened = yield* Ref.make(0);
      const slowClosed = yield* Ref.make(0);
      const slowEntered = yield* Deferred.make<void>();
      const candidateClosed = yield* Ref.make(0);
      const prepareCount = yield* Ref.make(0);
      const handleRef = yield* Ref.make<TickHandle | undefined>(undefined);

      const Echo = Ability("echo-int", {
        description: "Capture seq",
        effect: "reads",
        input: { seq: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ seq }) =>
          Ref.update(received, (list) => [...list, seq]).pipe(
            Effect.as({ ok: true }),
          ),
        ),
      );

      const primarySvc = makeReloadService({
        starts: yield* Ref.make(0),
        cleanups: v1Cleanups,
        handleRef,
      });

      const fastStagedSvc = EventService("fast-staged", {
        description: "Acquires resource and becomes ready immediately",
        config: {},
        events: {},
      }).implement(() =>
        Effect.acquireRelease(
          Ref.update(fastOpened, (n) => n + 1),
          () => Ref.update(fastClosed, (n) => n + 1),
        ).pipe(Effect.asVoid),
      );

      const slowStagedSvc = EventService("slow-staged", {
        description: "Acquires partial resource then blocks until interrupted",
        config: {},
        events: {},
      }).implement(() =>
        Effect.gen(function* () {
          yield* Effect.acquireRelease(
            Ref.update(slowOpened, (n) => n + 1),
            () => Ref.update(slowClosed, (n) => n + 1),
          );
          yield* Deferred.succeed(slowEntered, undefined);
          return yield* Effect.never;
        }),
      );

      const configRef = yield* Ref.make<DaemonConfig>({
        services: {
          primary: { service: "reload-src", config: { version: "1" } },
        },
        triggers: {
          job: {
            service: "primary",
            event: "tick",
            target: "echo-int",
            input: { seq: "$event.seq" },
          },
        },
      });

      const catalogueLayer = Catalogue.layer([Echo]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const trackingResolver = Layer.effect(
        DaemonTargetResolver,
        Effect.gen(function* () {
          const catalogue = yield* Catalogue;
          return DaemonTargetResolver.of({
            prepare: () =>
              Effect.gen(function* () {
                const n = yield* Ref.updateAndGet(prepareCount, (c) => c + 1);
                if (n === 2) {
                  yield* Effect.addFinalizer(() =>
                    Ref.update(candidateClosed, (c) => c + 1),
                  );
                }
                const targets: GenerationTargets = {
                  resolve: (trigger, target) =>
                    catalogue.get(target).pipe(
                      Effect.mapError((error) =>
                        DaemonTargetUnavailable.make({
                          trigger,
                          target,
                          reason: error.message,
                        }),
                      ),
                    ),
                  verifyTrust: () => Effect.void,
                };
                return targets;
              }),
          });
        }),
      ).pipe(Layer.provide(catalogueLayer));

      const layer = Layer.mergeAll(
        catalogueLayer,
        trackingResolver,
        Layer.succeed(
          DaemonConfigSource,
          DaemonConfigSource.of({ read: Ref.get(configRef) }),
        ),
        DaemonServiceLoader.layerWithExternal((type) => {
          if (type === "reload-src") {
            return Effect.succeed({ implementation: primarySvc, digest: "p1" });
          }
          if (type === "fast-staged") {
            return Effect.succeed({
              implementation: fastStagedSvc,
              digest: "f1",
            });
          }
          return Effect.succeed({
            implementation: slowStagedSvc,
            digest: "s1",
          });
        }),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          const rt = requireDefined(yield* Ref.get(handleRef), "rt");

          yield* Ref.set(configRef, {
            services: {
              primary: { service: "reload-src", config: { version: "1" } },
              fast: { service: "fast-staged", config: {} },
              slow: { service: "slow-staged", config: {} },
            },
            triggers: {
              job: {
                service: "primary",
                event: "tick",
                target: "echo-int",
                input: { seq: "$event.seq" },
              },
            },
          });

          const reloadFiber = yield* Effect.forkChild(runtime.reload);
          yield* Deferred.await(slowEntered);
          yield* waitRef(fastOpened, (n) => n === 1);

          // Interrupt reload mid-staging -> all staged services + candidate catalogue MUST clean up.
          yield* Fiber.interrupt(reloadFiber);

          expect(yield* Ref.get(fastOpened)).toBe(1);
          expect(yield* Ref.get(fastClosed)).toBe(1);
          expect(yield* Ref.get(slowOpened)).toBe(1);
          expect(yield* Ref.get(slowClosed)).toBe(1);
          expect(yield* Ref.get(candidateClosed)).toBe(1);

          // Active generation 1 and primary service are completely untouched.
          expect(yield* Ref.get(v1Cleanups)).toBe(0);
          const status = yield* runtime.status;
          expect(status.generation).toBe(1);
          expect(status.services.map((s) => `${s.name}:${s.state}`)).toEqual([
            "primary:ready",
          ]);

          yield* rt.emit("after-interrupt");
          yield* waitRef(received, (list) => list.length === 1);
          expect(yield* Ref.get(received)).toEqual(["after-interrupt"]);

          // Reload lock was released cleanly so a subsequent valid reload succeeds.
          yield* Ref.set(configRef, {
            services: {
              primary: { service: "reload-src", config: { version: "1" } },
              fast: { service: "fast-staged", config: {} },
            },
            triggers: {
              job: {
                service: "primary",
                event: "tick",
                target: "echo-int",
                input: { seq: "$event.seq" },
              },
            },
          });
          const recovered = yield* runtime.reload;
          expect(recovered).toEqual({ reloaded: true, generation: 2 });
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("accepted dispatch from a service's scoped fiber survives service retirement during reload", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const trustEntered = yield* Deferred.make<void>();
      const trustRelease = yield* Deferred.make<void>();
      const triggerEmit = yield* Deferred.make<void>();
      const scopedInterrupted = yield* Deferred.make<void>();
      const ran = yield* Ref.make<ReadonlyArray<string>>([]);
      const v1Cleanups = yield* Ref.make(0);
      const gen1Closed = yield* Ref.make(false);
      const prepareCount = yield* Ref.make(0);
      const trustCalls = yield* Ref.make(0);

      const Job = Ability("retire-survive-job", {
        description: "Record seq after surviving retirement",
        effect: "reads",
        input: { label: Schema.String, seq: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ label, seq }) =>
          Ref.update(ran, (list) => [...list, `${label}:${seq}`]).pipe(
            Effect.as({ ok: true }),
          ),
        ),
      );

      const ScopedEmitter = EventService("scoped-src", {
        description: "Emits from a fiber scoped to the service instance",
        config: { version: Schema.String },
        events: { tick: { seq: Schema.String } },
      }).implement(
        Effect.fnUntraced(function* (config, runtime) {
          if (config.version === "1") {
            yield* Effect.addFinalizer(() =>
              Ref.update(v1Cleanups, (n) => n + 1),
            );
            yield* Deferred.await(triggerEmit).pipe(
              Effect.andThen(runtime.emit("tick", { seq: "before-retire" })),
              Effect.onInterrupt(() =>
                Deferred.succeed(scopedInterrupted, undefined).pipe(
                  Effect.asVoid,
                ),
              ),
              Effect.forkScoped,
            );
          }
        }),
      );

      const configRef = yield* Ref.make<DaemonConfig>({
        services: { src: { service: "scoped-src", config: { version: "1" } } },
        triggers: {
          job: {
            service: "src",
            event: "tick",
            target: "retire-survive-job",
            project: "/tmp/retire-proj",
            input: { label: "g1", seq: "$event.seq" },
          },
        },
      });

      const catalogueLayer = Catalogue.layer([Job]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const resolverLayer = Layer.effect(
        DaemonTargetResolver,
        Effect.gen(function* () {
          const catalogue = yield* Catalogue;
          return DaemonTargetResolver.of({
            prepare: () =>
              Effect.gen(function* () {
                const genNum = yield* Ref.updateAndGet(
                  prepareCount,
                  (n) => n + 1,
                );
                if (genNum === 1) {
                  yield* Effect.addFinalizer(() => Ref.set(gen1Closed, true));
                }
                const targets: GenerationTargets = {
                  resolve: (trigger, target) =>
                    catalogue.get(target).pipe(
                      Effect.mapError((error) =>
                        DaemonTargetUnavailable.make({
                          trigger,
                          target,
                          reason: error.message,
                        }),
                      ),
                    ),
                  verifyTrust: () =>
                    Ref.updateAndGet(trustCalls, (n) => n + 1).pipe(
                      Effect.flatMap((n) =>
                        genNum === 1 && n === 2
                          ? Deferred.succeed(trustEntered, undefined).pipe(
                              Effect.andThen(Deferred.await(trustRelease)),
                            )
                          : Effect.void,
                      ),
                    ),
                };
                return targets;
              }),
          });
        }),
      ).pipe(Layer.provide(catalogueLayer));

      const layer = Layer.mergeAll(
        catalogueLayer,
        resolverLayer,
        Layer.succeed(
          DaemonConfigSource,
          DaemonConfigSource.of({ read: Ref.get(configRef) }),
        ),
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: ScopedEmitter, digest: "s1" }),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();

          // Trigger v1's scoped fiber to emit and pause inside Gen 1's verifyTrust.
          yield* Deferred.succeed(triggerEmit, undefined);
          yield* Deferred.await(trustEntered);

          // Reload replacing v1 with v2 -> closes v1.scope and interrupts v1's scoped fiber.
          yield* Ref.set(configRef, {
            services: {
              src: { service: "scoped-src", config: { version: "2" } },
            },
            triggers: {
              job: {
                service: "src",
                event: "tick",
                target: "retire-survive-job",
                project: "/tmp/retire-proj",
                input: { label: "g2", seq: "$event.seq" },
              },
            },
          });

          const reloaded = yield* runtime.reload;
          expect(reloaded).toEqual({ reloaded: true, generation: 2 });
          // v1's scoped emitter fiber WAS interrupted and v1 cleaned up, while Gen 1 stays open!
          yield* Deferred.await(scopedInterrupted);
          expect(yield* Ref.get(v1Cleanups)).toBe(1);
          expect(yield* Ref.get(gen1Closed)).toBe(false);

          // Release verifyTrust -> accepted dispatch survives retirement and executes with g1's original mapping!
          yield* Deferred.succeed(trustRelease, undefined);
          yield* waitRef(ran, (list) => list.length === 1);
          yield* waitRef(gen1Closed, (closed) => closed);
          expect(yield* Ref.get(ran)).toEqual(["g1:before-retire"]);
          expect(yield* Ref.get(gen1Closed)).toBe(true);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("stop serializes against in-flight reload so no staged service can commit after stop", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const v1Opened = yield* Ref.make(0);
      const v1Closed = yield* Ref.make(0);
      const v2Opened = yield* Ref.make(0);
      const v2Closed = yield* Ref.make(0);
      const v2Entered = yield* Deferred.make<void>();
      const v2Release = yield* Deferred.make<void>();

      const StagedSvc = EventService("stop-race-src", {
        description: "v2 pauses in start so stop can race reload",
        config: { version: Schema.String },
        events: {},
      }).implement(
        Effect.fnUntraced(function* (config) {
          if (config.version === "1") {
            yield* Effect.acquireRelease(
              Ref.update(v1Opened, (n) => n + 1),
              () => Ref.update(v1Closed, (n) => n + 1),
            );
            return;
          }
          yield* Effect.acquireRelease(
            Ref.update(v2Opened, (n) => n + 1),
            () => Ref.update(v2Closed, (n) => n + 1),
          );
          yield* Deferred.succeed(v2Entered, undefined);
          yield* Deferred.await(v2Release);
        }),
      );

      const configRef = yield* Ref.make<DaemonConfig>({
        services: {
          src: { service: "stop-race-src", config: { version: "1" } },
        },
        triggers: {},
      });

      const catalogueLayer = Catalogue.layer<never>([]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const layer = Layer.mergeAll(
        catalogueLayer,
        Layer.succeed(
          DaemonConfigSource,
          DaemonConfigSource.of({ read: Ref.get(configRef) }),
        ),
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: StagedSvc, digest: "r1" }),
        ),
        DaemonTargetResolver.layerFromCatalogue.pipe(
          Layer.provide(catalogueLayer),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime({
            shutdownTimeout: "2 seconds",
          });

          yield* Ref.set(configRef, {
            services: {
              src: { service: "stop-race-src", config: { version: "2" } },
            },
            triggers: {},
          });

          // Start reload and wait until v2 is mid-staging (acquired resource, awaiting v2Release).
          const reloadFiber = yield* Effect.forkChild(runtime.reload);
          yield* Deferred.await(v2Entered);

          // Call stop while reload is mid-staging -> stop aborts reload and closes both v1 and staged v2.
          const stopRes = yield* runtime.stop;
          expect(stopRes).toEqual({
            stopped: true,
            timedOut: false,
            pendingRuns: 0,
            pendingServices: 0,
          });

          // Even if v2Release resolves, reload MUST have failed (never committed generation 2).
          yield* Deferred.succeed(v2Release, undefined);
          const reloadExit = yield* Fiber.await(reloadFiber);
          expect(Exit.isFailure(reloadExit)).toBe(true);
          expect((yield* runtime.status).generation).toBe(1);
          expect(yield* Ref.get(v1Opened)).toBe(1);
          expect(yield* Ref.get(v1Closed)).toBe(1);
          expect(yield* Ref.get(v2Opened)).toBe(1);
          expect(yield* Ref.get(v2Closed)).toBe(1);

          // Reload invoked after stop fails immediately.
          const afterStop = yield* Effect.result(runtime.reload);
          expect(afterStop._tag).toBe("Failure");
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));
