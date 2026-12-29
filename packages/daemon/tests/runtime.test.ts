import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunServices from "@effect/platform-bun/BunServices";
import { Deferred, Effect, Fiber, Layer, Ref, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { TestClock } from "effect/testing";
import { Ability } from "suco";
import { Catalogue } from "suco/catalogue";
import { memoryHistoryLayer } from "suco/local";
import { RunLog } from "suco/runs";
import { EventService, EventServiceFailed } from "suco/services";
import { memoryStatesLayer } from "suco/state";
import {
  type DaemonConfig,
  DaemonConfigSource,
  DaemonServiceLoader,
  DaemonTargetResolver,
  DaemonTargetUnavailable,
  type GenerationTargets,
  type LoadedEventService,
  makeDaemonRuntime,
  makeIpcHandler,
  sendIpcRequest,
  startIpcServer,
} from "../src/index.ts";

class DemoAbilityError extends Schema.TaggedError<DemoAbilityError>()(
  "DemoAbilityError",
  { reason: Schema.String },
) {}

interface MsgPayload {
  readonly channel?: string;
  readonly body?: string;
  readonly target?: string;
}

interface ManualHandle {
  readonly emit: (payload: MsgPayload) => Effect.Effect<void>;
  readonly fail: (reason: string) => Effect.Effect<void>;
}

const makeManualEmitterService = (
  name: string,
  counters: {
    readonly starts: Ref.Ref<number>;
    readonly cleanups: Ref.Ref<number>;
    readonly handleRef: Ref.Ref<ManualHandle | undefined>;
  },
) => {
  const Svc = EventService(name, {
    description: `Manual test service ${name}`,
    config: {
      failOnStart: Schema.optionalKey(Schema.Boolean),
      label: Schema.optionalKey(Schema.String),
    },
    events: {
      msg: {
        channel: Schema.optionalKey(Schema.String),
        body: Schema.optionalKey(Schema.String),
        target: Schema.optionalKey(Schema.String),
      },
    },
  });
  return Svc.implement(
    Effect.fnUntraced(function* (config, runtime) {
      yield* Effect.acquireRelease(
        Ref.update(counters.starts, (n) => n + 1),
        () => Ref.update(counters.cleanups, (n) => n + 1),
      );
      if (config.failOnStart === true) {
        return yield* EventServiceFailed.make({
          service: name,
          reason: "simulated startup failure",
        });
      }
      yield* Ref.set(counters.handleRef, {
        emit: (payload) => runtime.emit("msg", payload),
        fail: (reason) => runtime.fail(reason).pipe(Effect.ignore),
      });
    }),
  );
};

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

const emptyCatalogueLayer = Catalogue.layer<never>([]).pipe(
  Layer.provideMerge(baseInfraLayer),
);

test("zero-trigger service starts, reports ready, and cleans up; failing peer releases partial resources", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const okStarts = yield* Ref.make(0);
      const okCleanups = yield* Ref.make(0);
      const okHandle = yield* Ref.make<ManualHandle | undefined>(undefined);
      const badStarts = yield* Ref.make(0);
      const badCleanups = yield* Ref.make(0);
      const badHandle = yield* Ref.make<ManualHandle | undefined>(undefined);

      const okSvc = makeManualEmitterService("healthy", {
        starts: okStarts,
        cleanups: okCleanups,
        handleRef: okHandle,
      });
      const badSvc = makeManualEmitterService("broken", {
        starts: badStarts,
        cleanups: badCleanups,
        handleRef: badHandle,
      });

      const config: DaemonConfig = {
        services: {
          idle: { service: "healthy", config: {} },
          bad: { service: "broken", config: { failOnStart: true } },
        },
        triggers: {},
      };

      const services: Readonly<Record<string, LoadedEventService>> = {
        healthy: { implementation: okSvc, digest: "d1" },
        broken: { implementation: badSvc, digest: "d2" },
      };

      const layer = Layer.mergeAll(
        emptyCatalogueLayer,
        DaemonConfigSource.layerStatic(config),
        DaemonServiceLoader.layerWithExternal((type) =>
          services[type] === undefined
            ? Effect.die(`unexpected ${type}`)
            : Effect.succeed(services[type]),
        ),
        DaemonTargetResolver.layerFromCatalogue.pipe(
          Layer.provide(emptyCatalogueLayer),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          const status = yield* runtime.status;
          const byName = new Map(status.services.map((s) => [s.name, s]));

          expect(byName.get("idle")?.state).toBe("ready");
          expect(byName.get("bad")?.state).toBe("failed");
          expect(byName.get("bad")?.error).toContain(
            "simulated startup failure",
          );
          expect(yield* Ref.get(okStarts)).toBe(1);
          expect(yield* Ref.get(okCleanups)).toBe(0);
          expect(yield* Ref.get(badStarts)).toBe(1);
          expect(yield* Ref.get(badCleanups)).toBe(1);

          const stop1 = yield* runtime.stop;
          expect(stop1.stopped).toBe(true);
          expect(stop1.timedOut).toBe(false);
          expect(yield* Ref.get(okCleanups)).toBe(1);

          const stop2 = yield* runtime.stop;
          expect(stop2.stopped).toBe(true);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("runtime service failure isolates to the failing service while peer keeps listening", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const received = yield* Ref.make<ReadonlyArray<string>>([]);
      const RecordMsg = Ability("record-msg", {
        description: "Record message body",
        effect: "writes",
        input: { body: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ body }) =>
          Ref.update(received, (items) => [...items, body]).pipe(
            Effect.as({ ok: true }),
          ),
        ),
      );

      const s1Handle = yield* Ref.make<ManualHandle | undefined>(undefined);
      const s1Cleanups = yield* Ref.make(0);
      const s2Handle = yield* Ref.make<ManualHandle | undefined>(undefined);
      const s2Cleanups = yield* Ref.make(0);

      const s1 = makeManualEmitterService("src-a", {
        starts: yield* Ref.make(0),
        cleanups: s1Cleanups,
        handleRef: s1Handle,
      });
      const s2 = makeManualEmitterService("src-b", {
        starts: yield* Ref.make(0),
        cleanups: s2Cleanups,
        handleRef: s2Handle,
      });

      const config: DaemonConfig = {
        services: {
          a: { service: "src-a", config: {} },
          b: { service: "src-b", config: {} },
        },
        triggers: {
          fromA: {
            service: "a",
            event: "msg",
            target: "record-msg",
            input: { body: "$event.body" },
          },
          fromB: {
            service: "b",
            event: "msg",
            target: "record-msg",
            input: { body: "$event.body" },
          },
        },
      };

      const catalogueLayer = Catalogue.layer([RecordMsg]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const layer = Layer.mergeAll(
        catalogueLayer,
        DaemonConfigSource.layerStatic(config),
        DaemonServiceLoader.layerWithExternal((type) =>
          Effect.succeed(
            type === "src-a"
              ? { implementation: s1, digest: "a" }
              : { implementation: s2, digest: "b" },
          ),
        ),
        DaemonTargetResolver.layerFromCatalogue.pipe(
          Layer.provide(catalogueLayer),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          const rtA = requireDefined(yield* Ref.get(s1Handle), "rtA");
          const rtB = requireDefined(yield* Ref.get(s2Handle), "rtB");

          yield* rtA.fail("broker disconnected");
          yield* waitRef(s1Cleanups, (n) => n === 1);

          const status = yield* runtime.status;
          const byName = new Map(status.services.map((s) => [s.name, s]));
          expect(byName.get("a")?.state).toBe("failed");
          expect(byName.get("a")?.error).toBe("broker disconnected");
          expect(byName.get("b")?.state).toBe("ready");
          expect(yield* Ref.get(s2Cleanups)).toBe(0);

          yield* rtB.emit({ body: "still-alive" });
          yield* waitRef(received, (items) => items.length === 1);
          expect(yield* Ref.get(received)).toEqual(["still-alive"]);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("two events separated by cancellation and ability failure keep service listening and record history", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const gate1 = yield* Deferred.make<void>();
      const started1 = yield* Deferred.make<void>();
      const callCount = yield* Ref.make(0);
      const serviceStarts = yield* Ref.make(0);
      const handleRef = yield* Ref.make<ManualHandle | undefined>(undefined);

      const Work = Ability("long-work", {
        description: "Long running or failing work",
        effect: "reads",
        input: { mode: Schema.String },
        output: { done: Schema.Boolean },
        errors: [DemoAbilityError],
      }).implement(
        Effect.succeed(({ mode }) =>
          Effect.gen(function* () {
            yield* Ref.update(callCount, (n) => n + 1);
            if (mode === "block") {
              yield* Deferred.succeed(started1, undefined);
              yield* Deferred.await(gate1);
              return { done: true };
            }
            if (mode === "fail") {
              return yield* DemoAbilityError.make({ reason: "boom" });
            }
            return { done: true };
          }),
        ),
      );

      const svc = makeManualEmitterService("emitter", {
        starts: serviceStarts,
        cleanups: yield* Ref.make(0),
        handleRef,
      });

      const config: DaemonConfig = {
        services: { em: { service: "emitter", config: {} } },
        triggers: {
          work: {
            service: "em",
            event: "msg",
            target: "long-work",
            input: { mode: "$event.body" },
          },
        },
      };

      const catalogueLayer = Catalogue.layer([Work]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const layer = Layer.mergeAll(
        catalogueLayer,
        DaemonConfigSource.layerStatic(config),
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: svc, digest: "v1" }),
        ),
        DaemonTargetResolver.layerFromCatalogue.pipe(
          Layer.provide(catalogueLayer),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          const rt = requireDefined(yield* Ref.get(handleRef), "rt");

          yield* rt.emit({ body: "block" });
          yield* Deferred.await(started1);
          const active = yield* runtime.runs;
          expect(active.length).toBe(1);
          const firstRun = requireDefined(active[0], "firstRun");
          const run1Id = firstRun.runId;
          expect(firstRun.trigger).toBe("work");
          expect(firstRun.service).toBe("em");
          expect(firstRun.target).toBe("long-work");

          const cancel1 = yield* runtime.cancel(run1Id);
          expect(cancel1).toEqual({ runId: run1Id, status: "cancelled" });
          expect(yield* runtime.runs).toEqual([]);

          expect(yield* runtime.cancel(run1Id)).toEqual({
            runId: run1Id,
            status: "already_finished",
          });
          expect(yield* runtime.cancel("unknown-run-id")).toEqual({
            runId: "unknown-run-id",
            status: "not_found",
          });

          yield* rt.emit({ body: "ok" });
          yield* waitRef(callCount, (n) => n === 2);
          yield* waitUntil(
            runtime.runs.pipe(Effect.map((list) => list.length === 0)),
          );

          yield* rt.emit({ body: "fail" });
          yield* waitRef(callCount, (n) => n === 3);
          yield* waitUntil(
            runtime.runs.pipe(Effect.map((list) => list.length === 0)),
          );

          expect(yield* Ref.get(serviceStarts)).toBe(1);
          expect(yield* Ref.get(callCount)).toBe(3);

          const log = yield* RunLog;
          const history = yield* log.recent({
            session: "daemon:work",
            limit: 10,
          });
          expect(history.length).toBe(3);
          const [h1, h2, h3] = history;
          expect(String(h1?.rootId)).toBe(run1Id);
          expect(h1?.steps[0]?.status).toBe("failed");
          expect(h1?.steps[0]?.reason).toBe("interrupted");
          expect(h2?.steps[0]?.status).toBe("succeeded");
          expect(h3?.steps[0]?.status).toBe("failed");
          expect(h3?.steps[0]?.reason).toBe("DemoAbilityError");
          expect(new Set(history.map((h) => h.trace)).size).toBe(3);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("built-in cron matches two triggers on one tick, ignores non-matching schedule, and shares event trace", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const seen = yield* Ref.make<ReadonlyArray<string>>([]);
      const Ping = Ability("ping-job", {
        description: "Record ping schedule",
        effect: "reads",
        input: { tag: Schema.String, schedule: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ tag, schedule }) =>
          Ref.update(seen, (list) => [...list, `${tag}:${schedule}`]).pipe(
            Effect.as({ ok: true }),
          ),
        ),
      );

      const config: DaemonConfig = {
        services: {
          clock: {
            service: "cron",
            config: {
              schedules: {
                fast: { cron: "* * * * *" },
                slow: { cron: "0 0 * * *" },
              },
            },
          },
        },
        triggers: {
          first: {
            service: "clock",
            event: "tick",
            match: { schedule: "fast" },
            target: "ping-job",
            input: { tag: "a", schedule: "$event.schedule" },
          },
          second: {
            service: "clock",
            event: "tick",
            match: { schedule: "fast" },
            target: "ping-job",
            input: { tag: "b", schedule: "$event.schedule" },
          },
          other: {
            service: "clock",
            event: "tick",
            match: { schedule: "slow" },
            target: "ping-job",
            input: { tag: "c", schedule: "$event.schedule" },
          },
        },
      };

      const catalogueLayer = Catalogue.layer([Ping]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const layer = Layer.mergeAll(
        catalogueLayer,
        TestClock.layer(),
        DaemonConfigSource.layerStatic(config),
        DaemonServiceLoader.layerBuiltin,
        DaemonTargetResolver.layerFromCatalogue.pipe(
          Layer.provide(catalogueLayer),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          yield* TestClock.adjust("60 seconds");
          yield* waitRef(seen, (list) => list.length === 2);
          yield* waitUntil(
            runtime.runs.pipe(Effect.map((list) => list.length === 0)),
          );

          expect((yield* Ref.get(seen)).toSorted()).toEqual([
            "a:fast",
            "b:fast",
          ]);
          const log = yield* RunLog;
          const runs = yield* log.recent({ ability: "ping-job", limit: 10 });
          expect(runs.length).toBe(2);
          expect(runs[0]?.rootId).not.toBe(runs[1]?.rootId);
          expect(runs[0]?.trace).toBe(runs[1]?.trace);
          expect(runs[0]?.trace).not.toBeNull();
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("multiline payload preserved, malformed mapping isolated, payload cannot select target, and overlap defaults to skip", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const bodies = yield* Ref.make<ReadonlyArray<string>>([]);
      const otherCalled = yield* Ref.make(0);
      const handleRef = yield* Ref.make<ManualHandle | undefined>(undefined);

      const Process = Ability("process-body", {
        description: "Capture multiline body",
        effect: "reads",
        input: { payload: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ payload }) =>
          Effect.gen(function* () {
            yield* Ref.update(bodies, (list) => [...list, payload]);
            if (payload === "hold") {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(gate);
            }
            return { ok: true };
          }),
        ),
      );

      const Other = Ability("other-ability", {
        description: "Must never be selected by event payload",
        effect: "reads",
        input: {},
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(() =>
          Ref.update(otherCalled, (n) => n + 1).pipe(Effect.as({ ok: true })),
        ),
      );

      const svc = makeManualEmitterService("bus", {
        starts: yield* Ref.make(0),
        cleanups: yield* Ref.make(0),
        handleRef,
      });

      const config: DaemonConfig = {
        services: { bus: { service: "bus", config: {} } },
        triggers: {
          good: {
            service: "bus",
            event: "msg",
            target: "process-body",
            input: { payload: "$event.body" },
          },
          missingField: {
            service: "bus",
            event: "msg",
            target: "process-body",
            input: { payload: "$event.channel" },
          },
        },
      };

      const catalogueLayer = Catalogue.layer([Process, Other]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const layer = Layer.mergeAll(
        catalogueLayer,
        DaemonConfigSource.layerStatic(config),
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: svc, digest: "v1" }),
        ),
        DaemonTargetResolver.layerFromCatalogue.pipe(
          Layer.provide(catalogueLayer),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          const rt = requireDefined(yield* Ref.get(handleRef), "rt");

          const multiline = "line 1\nline 2\nline 3";
          yield* rt.emit({ body: multiline, target: "other-ability" });
          yield* waitRef(bodies, (list) => list.length === 1);
          yield* waitUntil(
            runtime.runs.pipe(Effect.map((list) => list.length === 0)),
          );

          expect(yield* Ref.get(bodies)).toEqual([multiline]);
          expect(yield* Ref.get(otherCalled)).toBe(0);

          yield* rt.emit({ body: "hold" });
          yield* Deferred.await(started);
          yield* rt.emit({ body: "should-be-skipped" });
          yield* Effect.yieldNow;
          expect((yield* runtime.runs).length).toBe(1);

          yield* Deferred.succeed(gate, undefined);
          yield* waitUntil(
            runtime.runs.pipe(Effect.map((list) => list.length === 0)),
          );
          expect(yield* Ref.get(bodies)).toEqual([multiline, "hold"]);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));

test("destructive target requires allowDestroys and modified project trust refuses execution", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const destroyed = yield* Ref.make(0);
      const projectCalls = yield* Ref.make(0);
      const trustedRef = yield* Ref.make(true);
      const handleRef = yield* Ref.make<ManualHandle | undefined>(undefined);

      const Wipe = Ability("wipe-it", {
        description: "Destructive test ability",
        effect: "destroys",
        input: {},
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(() =>
          Ref.update(destroyed, (n) => n + 1).pipe(Effect.as({ ok: true })),
        ),
      );

      const ProjectJob = Ability("project-job", {
        description: "Project scoped ability",
        effect: "reads",
        input: {},
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(() =>
          Ref.update(projectCalls, (n) => n + 1).pipe(Effect.as({ ok: true })),
        ),
      );

      const svc = makeManualEmitterService("bus", {
        starts: yield* Ref.make(0),
        cleanups: yield* Ref.make(0),
        handleRef,
      });

      const catalogueLayer = Catalogue.layer([Wipe, ProjectJob]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );

      const customResolver = Layer.effect(
        DaemonTargetResolver,
        Effect.gen(function* () {
          const catalogue = yield* Catalogue;
          return DaemonTargetResolver.of({
            prepare: () =>
              Effect.succeed<GenerationTargets>({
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
                verifyTrust: (trigger, target, project) =>
                  Ref.get(trustedRef).pipe(
                    Effect.flatMap((trusted) =>
                      trusted
                        ? Effect.void
                        : Effect.fail(
                            DaemonTargetUnavailable.make({
                              trigger,
                              target,
                              project,
                              reason:
                                "Project ability changed since suco trust.",
                            }),
                          ),
                    ),
                  ),
              }),
          });
        }),
      ).pipe(Layer.provide(catalogueLayer));

      const badConfig: DaemonConfig = {
        services: { bus: { service: "bus", config: {} } },
        triggers: {
          unsafe: {
            service: "bus",
            event: "msg",
            target: "wipe-it",
          },
        },
      };
      const badLayer = Layer.mergeAll(
        catalogueLayer,
        customResolver,
        DaemonConfigSource.layerStatic(badConfig),
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: svc, digest: "v1" }),
        ),
      );
      const badResult = yield* Effect.scoped(makeDaemonRuntime()).pipe(
        Effect.result,
        Effect.provide(badLayer),
      );
      expect(badResult._tag).toBe("Failure");
      expect(yield* Ref.get(destroyed)).toBe(0);

      const projConfig: DaemonConfig = {
        services: { bus: { service: "bus", config: {} } },
        triggers: {
          proj: {
            service: "bus",
            event: "msg",
            target: "project-job",
            project: "/tmp/example-project",
          },
        },
      };
      const projLayer = Layer.mergeAll(
        catalogueLayer,
        customResolver,
        DaemonConfigSource.layerStatic(projConfig),
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: svc, digest: "v1" }),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* makeDaemonRuntime();
          const rt = requireDefined(yield* Ref.get(handleRef), "rt");
          yield* Ref.set(trustedRef, false);
          yield* rt.emit({});
          yield* Effect.yieldNow;
          expect(yield* Ref.get(projectCalls)).toBe(0);
        }),
      ).pipe(Effect.provide(projLayer));
    }),
  ));

test("makeIpcHandler serves status, runs, reload, and stop over Unix domain socket", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "suco-d-"));
      const socketPath = join(dir, "d.sock");
      try {
        const stoppedSignal = yield* Deferred.make<void>();
        const svc = makeManualEmitterService("bus", {
          starts: yield* Ref.make(0),
          cleanups: yield* Ref.make(0),
          handleRef: yield* Ref.make<ManualHandle | undefined>(undefined),
        });
        const config: DaemonConfig = {
          services: { bus: { service: "bus", config: {} } },
          triggers: {},
        };
        const layer = Layer.mergeAll(
          BunServices.layer,
          emptyCatalogueLayer,
          DaemonConfigSource.layerStatic(config),
          DaemonServiceLoader.layerWithExternal(() =>
            Effect.succeed({ implementation: svc, digest: "v1" }),
          ),
          DaemonTargetResolver.layerFromCatalogue.pipe(
            Layer.provide(emptyCatalogueLayer),
          ),
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* makeDaemonRuntime();
            yield* startIpcServer({
              socketPath,
              handler: makeIpcHandler(runtime, {
                onStop: Deferred.succeed(stoppedSignal, undefined).pipe(
                  Effect.asVoid,
                ),
              }),
            });

            const statusResp = yield* sendIpcRequest(
              { type: "status" },
              { socketPath },
            );
            expect(statusResp.ok).toBe(true);
            if (statusResp.ok && statusResp.result.type === "status") {
              expect(statusResp.result.services[0]?.name).toBe("bus");
              expect(statusResp.result.services[0]?.state).toBe("ready");
            }

            const reloadResp = yield* sendIpcRequest(
              { type: "reload" },
              { socketPath },
            );
            expect(reloadResp).toEqual({
              ok: true,
              result: { type: "reload", reloaded: true, generation: 2 },
            });

            const stopResp = yield* sendIpcRequest(
              { type: "stop" },
              { socketPath },
            );
            expect(stopResp.ok).toBe(true);
            if (stopResp.ok && stopResp.result.type === "stop") {
              expect(stopResp.result.stopped).toBe(true);
            }
            yield* Deferred.await(stoppedSignal);
          }),
        ).pipe(Effect.provide(layer));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }),
  ));

test("concurrent events for overlap:skip reserve atomically before async guards and release reservation on refusal", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const trustEntered = yield* Deferred.make<void>();
      const trustRelease = yield* Deferred.make<void>();
      const trustCalls = yield* Ref.make(0);
      const trustAllowed = yield* Ref.make(true);
      const ran = yield* Ref.make<ReadonlyArray<string>>([]);
      const handleRef = yield* Ref.make<ManualHandle | undefined>(undefined);

      const Job = Ability("atomic-skip-job", {
        description: "Capture admitted payload",
        effect: "reads",
        input: { body: Schema.String },
        output: { ok: Schema.Boolean },
      }).implement(
        Effect.succeed(({ body }) =>
          Ref.update(ran, (list) => [...list, body]).pipe(
            Effect.as({ ok: true }),
          ),
        ),
      );

      const svc = makeManualEmitterService("bus", {
        starts: yield* Ref.make(0),
        cleanups: yield* Ref.make(0),
        handleRef,
      });

      const config: DaemonConfig = {
        services: { bus: { service: "bus", config: {} } },
        triggers: {
          onlyOne: {
            service: "bus",
            event: "msg",
            target: "atomic-skip-job",
            project: "/tmp/atomic-overlap-project",
            input: { body: "$event.body" },
          },
        },
      };

      const catalogueLayer = Catalogue.layer([Job]).pipe(
        Layer.provideMerge(baseInfraLayer),
      );
      const resolverLayer = Layer.effect(
        DaemonTargetResolver,
        Effect.gen(function* () {
          const catalogue = yield* Catalogue;
          return DaemonTargetResolver.of({
            prepare: () =>
              Effect.succeed<GenerationTargets>({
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
                verifyTrust: (trigger, target, project) =>
                  Effect.gen(function* () {
                    const call = yield* Ref.updateAndGet(
                      trustCalls,
                      (n) => n + 1,
                    );
                    // Call 1 is startup validation; Call 2 is first live event (pause to test concurrent racer!).
                    if (call === 2) {
                      yield* Deferred.succeed(trustEntered, undefined);
                      yield* Deferred.await(trustRelease);
                    }
                    if (!(yield* Ref.get(trustAllowed))) {
                      return yield* DaemonTargetUnavailable.make({
                        trigger,
                        target,
                        project,
                        reason: "temporarily untrusted",
                      });
                    }
                  }),
              }),
          });
        }),
      ).pipe(Layer.provide(catalogueLayer));

      const layer = Layer.mergeAll(
        catalogueLayer,
        resolverLayer,
        DaemonConfigSource.layerStatic(config),
        DaemonServiceLoader.layerWithExternal(() =>
          Effect.succeed({ implementation: svc, digest: "v1" }),
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* makeDaemonRuntime();
          const rt = requireDefined(yield* Ref.get(handleRef), "rt");

          // Fire Event 1 (blocks inside verifyTrust while holding atomic overlap reservation).
          const f1 = yield* Effect.forkChild(rt.emit({ body: "first" }));
          yield* Deferred.await(trustEntered);

          // Fire concurrent Event 2 -> must skip atomically before even calling verifyTrust.
          const f2 = yield* Effect.forkChild(rt.emit({ body: "second" }));
          yield* Fiber.await(f2);
          expect(yield* Ref.get(trustCalls)).toBe(2);

          // Refuse Event 1 via trust failure -> reservation MUST be released cleanly.
          yield* Ref.set(trustAllowed, false);
          yield* Deferred.succeed(trustRelease, undefined);
          yield* Fiber.await(f1);
          expect(yield* Ref.get(ran)).toEqual([]);

          // Restore trust -> Event 3 is admitted (proving reservation was not leaked).
          yield* Ref.set(trustAllowed, true);
          yield* rt.emit({ body: "third" });
          yield* waitRef(ran, (list) => list.length === 1);
          yield* waitUntil(
            runtime.runs.pipe(Effect.map((list) => list.length === 0)),
          );
          expect(yield* Ref.get(ran)).toEqual(["third"]);
        }),
      ).pipe(Effect.provide(layer));
    }),
  ));
