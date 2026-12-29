import { expect, test } from "bun:test";
import { Deferred, Effect, Fiber, Layer, Ref, Schema } from "effect";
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

test("successful reload replaces changed service cleanly and ignores events emitted while staged", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const received = yield* Ref.make<ReadonlyArray<string>>([]);
      const starts = yield* Ref.make(0);
      const cleanups = yield* Ref.make(0);
      const handles = yield* Ref.make<ReadonlyArray<TickHandle>>([]);

      const Work = Ability("swap-job", {
        description: "Capture sequence values",
        effect: "reads",
        input: { seq: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ seq }) =>
          Ref.update(received, (items) => [...items, seq]).pipe(
            Effect.as({ ok: true }),
          ),
        ),
      );

      const Swappable = EventService("swap-src", {
        description:
          "Service emitting one event during startup and then live events",
        config: { version: Schema.String },
        events: { tick: { seq: Schema.String } },
      }).implement(
        Effect.fnUntraced(function* (config, runtime) {
          yield* Effect.acquireRelease(
            Ref.update(starts, (n) => n + 1),
            () => Ref.update(cleanups, (n) => n + 1),
          );
          if (config.version === "2") {
            yield* runtime.emit("tick", { seq: "staged-ignored" });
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

      const configRef = yield* Ref.make<DaemonConfig>({
        services: {
          src: { service: "swap-src", config: { version: "1" } },
        },
        triggers: {
          job: {
            service: "src",
            event: "tick",
            target: "swap-job",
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
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: Swappable, digest: "d1" }),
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
              src: { service: "swap-src", config: { version: "2" } },
            },
            triggers: {
              job: {
                service: "src",
                event: "tick",
                target: "swap-job",
                input: { seq: "$event.seq" },
              },
            },
          });

          const reloaded = yield* runtime.reload;
          expect(reloaded).toEqual({ reloaded: true, generation: 2 });
          expect(yield* Ref.get(starts)).toBe(2);
          expect(yield* Ref.get(cleanups)).toBe(1);

          const [oldRt, newRt] = yield* Ref.get(handles);
          yield* requireDefined(oldRt, "oldRt").emit("from-old");
          yield* requireDefined(newRt, "newRt").emit("from-new");
          yield* waitRef(received, (list) => list.length === 1);
          yield* waitUntil(
            runtime.runs.pipe(Effect.map((list) => list.length === 0)),
          );
          expect(yield* Ref.get(received)).toEqual(["from-new"]);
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
