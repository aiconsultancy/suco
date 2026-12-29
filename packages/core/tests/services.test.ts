import { expect, test } from "bun:test";
import { Cause, Effect, Exit, Schema, Scope } from "effect";
import {
  type AnyEventRuntime,
  EventService,
  EventServiceContractViolation,
  EventServiceFailed,
  InvalidEventServiceInput,
  isEventServiceImplementation,
} from "../src/services/index.ts";

const makeRecordingRuntime = (
  events: Array<{ readonly type: string; readonly payload: Schema.Json }>,
  failures: Array<string>,
): AnyEventRuntime => ({
  emit: (type, payload) =>
    Effect.sync(() => {
      events.push({ type, payload });
    }),
  fail: (reason) =>
    Effect.sync(() => {
      failures.push(reason);
    }),
});

test("EventService declares contract, identifies implementations, and emits validated JSON payloads", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const Webhook = EventService("webhook", {
        description: "Emit received webhook events.",
        config: { port: Schema.Int },
        events: {
          received: {
            id: Schema.String,
            count: Schema.Int,
          },
        },
      });

      const impl = Webhook.implement((config, runtime) =>
        runtime.emit("received", { id: "evt-1", count: config.port }),
      );

      expect(Webhook.contract.name).toBe("webhook");
      expect(impl.contract.name).toBe("webhook");
      expect(isEventServiceImplementation(impl)).toBe(true);
      expect(isEventServiceImplementation({})).toBe(false);

      const events: Array<{
        readonly type: string;
        readonly payload: Schema.Json;
      }> = [];
      const failures: Array<string> = [];
      yield* impl.start({ port: 8080 }, makeRecordingRuntime(events, failures));

      expect(events).toEqual([
        { type: "received", payload: { id: "evt-1", count: 8080 } },
      ]);
      expect(failures).toEqual([]);
    }).pipe(Effect.scoped),
  ));

test("EventService rejects invalid and excess config properties", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const Empty = EventService("heartbeat", {
        description: "No-config service.",
        config: {},
        events: { ping: {} },
      });
      const impl = Empty.implement(() => Effect.void);

      const exit = yield* Effect.exit(
        impl.start({ extra: true }, makeRecordingRuntime([], [])),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Cause.findErrorOption(exit.cause);
        expect(error._tag).toBe("Some");
        if (error._tag === "Some") {
          expect(error.value).toBeInstanceOf(InvalidEventServiceInput);
          expect(error.value._tag).toBe("InvalidEventServiceInput");
        }
      }
    }).pipe(Effect.scoped),
  ));

test("EventService rejects undeclared event types and invalid payloads as contract violations", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const Emitter = EventService("emitter", {
        description: "Emit structured events.",
        config: {},
        events: { tick: { count: Schema.Int } },
      });

      const callEmitUnsafe = (
        emit: (type: "tick", payload: { count: number }) => Effect.Effect<void>,
        type: string,
        payload: Record<string, unknown>,
      ): Effect.Effect<void> =>
        Effect.suspend(() => {
          const result: Effect.Effect<void> = Reflect.apply(emit, undefined, [
            type,
            payload,
          ]);
          return result;
        });

      const badType = Emitter.implement((_config, runtime) =>
        callEmitUnsafe(runtime.emit, "unknown", { count: 1 }),
      );

      const exitType = yield* Effect.exit(
        badType.start({}, makeRecordingRuntime([], [])),
      );
      expect(Exit.isFailure(exitType)).toBe(true);
      if (Exit.isFailure(exitType)) {
        expect(Cause.squash(exitType.cause)).toBeInstanceOf(
          EventServiceContractViolation,
        );
      }

      const badPayload = Emitter.implement((_config, runtime) =>
        callEmitUnsafe(runtime.emit, "tick", { count: "wrong" }),
      );
      const exitPayload = yield* Effect.exit(
        badPayload.start({}, makeRecordingRuntime([], [])),
      );
      expect(Exit.isFailure(exitPayload)).toBe(true);
      if (Exit.isFailure(exitPayload)) {
        expect(Cause.squash(exitPayload.cause)).toBeInstanceOf(
          EventServiceContractViolation,
        );
      }
    }).pipe(Effect.scoped),
  ));

test("EventService forwards fail(reason) to erased runtime and fails with EventServiceFailed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const Failing = EventService("failing", {
        description: "Report runtime failure.",
        config: {},
        events: { ping: {} },
      });

      const impl = Failing.implement((_config, runtime) =>
        runtime.fail("boom"),
      );

      const failures: Array<string> = [];
      const exit = yield* Effect.exit(
        impl.start({}, makeRecordingRuntime([], failures)),
      );

      expect(failures).toEqual(["boom"]);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Cause.findErrorOption(exit.cause);
        expect(error._tag).toBe("Some");
        if (error._tag === "Some") {
          expect(error.value).toBeInstanceOf(EventServiceFailed);
        }
      }
    }).pipe(Effect.scoped),
  ));

test("EventService releases scoped resources when scope closes or start fails", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const events: Array<string> = [];
      const Resourceful = EventService("resourceful", {
        description: "Acquire and release a resource.",
        config: { fail: Schema.Boolean },
        events: { ready: {} },
      });

      const impl = Resourceful.implement((config) =>
        Effect.gen(function* () {
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              events.push("acquired");
            }),
            () =>
              Effect.sync(() => {
                events.push("released");
              }),
          );
          if (config.fail) {
            return yield* EventServiceFailed.make({
              service: "resourceful",
              reason: "init failed",
            });
          }
        }),
      );

      const failScope = yield* Scope.make();
      const failed = yield* Effect.exit(
        impl
          .start({ fail: true }, makeRecordingRuntime([], []))
          .pipe(Scope.provide(failScope)),
      );
      expect(Exit.isFailure(failed)).toBe(true);
      yield* Scope.close(failScope, Exit.void);
      expect(events).toEqual(["acquired", "released"]);

      events.length = 0;
      const okScope = yield* Scope.make();
      yield* impl
        .start({ fail: false }, makeRecordingRuntime([], []))
        .pipe(Scope.provide(okScope));
      expect(events).toEqual(["acquired"]);
      yield* Scope.close(okScope, Exit.void);
      expect(events).toEqual(["acquired", "released"]);
    }),
  ));
