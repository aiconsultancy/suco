import { expect, test } from "bun:test";
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Layer,
  Schema,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import { type AnyEventRuntime, EventServiceFailed } from "suco/services";
import { cronService } from "../src/internal/cron.ts";

interface RecordedTick {
  readonly type: string;
  readonly payload: Schema.Json;
}

const makeRuntime = (
  ticks: Array<RecordedTick>,
  failures: Array<string>,
): AnyEventRuntime => ({
  emit: (type, payload) =>
    Effect.sync(() => {
      ticks.push({ type, payload });
    }),
  fail: (reason) =>
    Effect.sync(() => {
      failures.push(reason);
    }),
});

test("cron emits named ticks deterministically under TestClock", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ticks: Array<RecordedTick> = [];
      const failures: Array<string> = [];
      const scope = yield* Scope.make();

      yield* cronService
        .start(
          {
            schedules: {
              everyMinute: { cron: "* * * * *", timezone: "UTC" },
              everyTwoMinutes: { cron: "*/2 * * * *", timezone: "UTC" },
            },
          },
          makeRuntime(ticks, failures),
        )
        .pipe(Scope.provide(scope));

      // Advance 60 seconds: only everyMinute fires.
      yield* TestClock.adjust("60 seconds");
      expect(ticks).toEqual([
        {
          type: "tick",
          payload: {
            schedule: "everyMinute",
            scheduledAt: "1970-01-01T00:01:00.000Z",
          },
        },
      ]);

      // Advance another 60 seconds: both schedules fire at 00:02:00Z.
      yield* TestClock.adjust("60 seconds");
      expect(ticks).toHaveLength(3);
      expect(ticks.slice(1)).toContainEqual({
        type: "tick",
        payload: {
          schedule: "everyMinute",
          scheduledAt: "1970-01-01T00:02:00.000Z",
        },
      });
      expect(ticks.slice(1)).toContainEqual({
        type: "tick",
        payload: {
          schedule: "everyTwoMinutes",
          scheduledAt: "1970-01-01T00:02:00.000Z",
        },
      });
      expect(failures).toEqual([]);

      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

test("cron does not replay missed ticks across downtime", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ticks: Array<RecordedTick> = [];
      const failures: Array<string> = [];
      const firstScope = yield* Scope.make();

      yield* cronService
        .start(
          {
            schedules: {
              minute: { cron: "* * * * *", timezone: "UTC" },
            },
          },
          makeRuntime(ticks, failures),
        )
        .pipe(Scope.provide(firstScope));

      yield* TestClock.adjust("60 seconds");
      expect(ticks).toHaveLength(1);
      yield* Scope.close(firstScope, Exit.void);

      // Simulate downtime covering 4 missed ticks (00:02, 00:03, 00:04, 00:05).
      yield* TestClock.setTime(5 * 60 * 1000 + 30_000);
      expect(ticks).toHaveLength(1);

      const secondScope = yield* Scope.make();
      yield* cronService
        .start(
          {
            schedules: {
              minute: { cron: "* * * * *", timezone: "UTC" },
            },
          },
          makeRuntime(ticks, failures),
        )
        .pipe(Scope.provide(secondScope));

      // No backlogged ticks emitted on restart.
      yield* TestClock.adjust("1 second");
      expect(ticks).toHaveLength(1);

      // Only the next future tick fires.
      yield* TestClock.adjust("29 seconds");
      expect(ticks).toEqual([
        {
          type: "tick",
          payload: {
            schedule: "minute",
            scheduledAt: "1970-01-01T00:01:00.000Z",
          },
        },
        {
          type: "tick",
          payload: {
            schedule: "minute",
            scheduledAt: "1970-01-01T00:06:00.000Z",
          },
        },
      ]);

      expect(failures).toEqual([]);
      yield* Scope.close(secondScope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

test("cron supports IANA timezones and stops emitting after scope close", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ticks: Array<RecordedTick> = [];
      const scope = yield* Scope.make();

      // Start at 2026-01-01T00:59:30Z -> 2026-01-01T01:59:30+01:00 in Europe/Berlin.
      yield* TestClock.setTime(Date.parse("2026-01-01T00:59:30.000Z"));
      yield* cronService
        .start(
          {
            schedules: {
              berlinTwoAm: { cron: "0 2 * * *", timezone: "Europe/Berlin" },
            },
          },
          makeRuntime(ticks, []),
        )
        .pipe(Scope.provide(scope));

      yield* TestClock.adjust("30 seconds");
      expect(ticks).toEqual([
        {
          type: "tick",
          payload: {
            schedule: "berlinTwoAm",
            scheduledAt: "2026-01-01T01:00:00.000Z",
          },
        },
      ]);

      yield* Scope.close(scope, Exit.void);
      yield* TestClock.adjust("24 hours");
      expect(ticks).toHaveLength(1);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

test("cron emits once on small late wakeup jitter and skips stale deadlines", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const jitterTicks: Array<RecordedTick> = [];
      const failures: Array<string> = [];
      const baseNow = { current: 59_000 };
      const lateClock = yield* Effect.clockWith((clock) => {
        const custom: Clock.Clock = {
          currentTimeMillis: Effect.sync(() => baseNow.current),
          currentTimeNanos: Effect.sync(
            () => BigInt(baseNow.current) * 1_000_000n,
          ),
          currentTimeMillisUnsafe: () => baseNow.current,
          currentTimeNanosUnsafe: () => BigInt(baseNow.current) * 1_000_000n,
          monotonicTimeNanos: Effect.sync(
            () => BigInt(baseNow.current) * 1_000_000n,
          ),
          monotonicTimeNanosUnsafe: () => BigInt(baseNow.current) * 1_000_000n,
          sleep: (duration) =>
            clock.sleep(duration).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  // Wait 1: 50ms late wakeup past 00:01:00Z.
                  // Wait 2: jumps past 00:03:00Z (stale relative to 00:02:00Z).
                  // Wait 3: 20ms late wakeup past 00:04:00Z.
                  if (baseNow.current === 59_000) {
                    baseNow.current = 60_050;
                  } else if (baseNow.current === 60_050) {
                    baseNow.current = 180_010;
                  } else {
                    baseNow.current = 240_020;
                  }
                }),
              ),
            ),
        };
        return Effect.succeed(custom);
      });

      const jitterScope = yield* Scope.make();
      yield* cronService
        .start(
          {
            schedules: {
              minute: { cron: "* * * * *", timezone: "UTC" },
            },
          },
          makeRuntime(jitterTicks, failures),
        )
        .pipe(
          Scope.provide(jitterScope),
          Effect.provideService(Clock.Clock, lateClock),
        );

      // Wait 1: due 00:01:00Z, woke 00:01:00.050Z (< 00:02:00Z) -> emit.
      yield* TestClock.adjust("1 second");
      expect(jitterTicks).toEqual([
        {
          type: "tick",
          payload: {
            schedule: "minute",
            scheduledAt: "1970-01-01T00:01:00.000Z",
          },
        },
      ]);

      // Wait 2: due 00:02:00Z, woke 00:03:00.010Z (>= 00:03:00Z) -> skip stale.
      yield* TestClock.adjust("60 seconds");
      expect(jitterTicks).toHaveLength(1);

      // Wait 3: recomputed from 00:03:00.010Z -> due 00:04:00Z, woke 00:04:00.020Z -> emit.
      yield* TestClock.adjust("60 seconds");
      expect(jitterTicks).toEqual([
        {
          type: "tick",
          payload: {
            schedule: "minute",
            scheduledAt: "1970-01-01T00:01:00.000Z",
          },
        },
        {
          type: "tick",
          payload: {
            schedule: "minute",
            scheduledAt: "1970-01-01T00:04:00.000Z",
          },
        },
      ]);

      expect(failures).toEqual([]);
      yield* Scope.close(jitterScope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

test("cron emits once for a real short wall-clock schedule", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const firstTick = yield* Deferred.make<RecordedTick>();
      const failures: Array<string> = [];
      const scope = yield* Scope.make();

      yield* cronService
        .start(
          {
            schedules: {
              everySecond: { cron: "* * * * * *", timezone: "UTC" },
            },
          },
          {
            emit: (type, payload) =>
              Deferred.succeed(firstTick, { type, payload }).pipe(
                Effect.asVoid,
              ),
            fail: (reason) =>
              Effect.sync(() => {
                failures.push(reason);
              }),
          },
        )
        .pipe(Scope.provide(scope));

      const received = yield* Deferred.await(firstTick).pipe(
        Effect.timeout("5 seconds"),
        Effect.ensuring(Scope.close(scope, Exit.void)),
      );

      expect(received.type).toBe("tick");
      expect(failures).toEqual([]);
    }),
  ));

test("cron rejects invalid cron expressions and invalid timezones at start", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const badCron = yield* Effect.exit(
        cronService
          .start(
            { schedules: { broken: { cron: "not a cron" } } },
            makeRuntime([], []),
          )
          .pipe(Scope.provide(scope)),
      );
      expect(Exit.isFailure(badCron)).toBe(true);
      if (Exit.isFailure(badCron)) {
        const err = Cause.findErrorOption(badCron.cause);
        expect(err._tag).toBe("Some");
        if (err._tag === "Some") {
          expect(err.value).toBeInstanceOf(EventServiceFailed);
        }
      }

      const badTz = yield* Effect.exit(
        cronService
          .start(
            {
              schedules: {
                broken: { cron: "* * * * *", timezone: "Invalid/Zone" },
              },
            },
            makeRuntime([], []),
          )
          .pipe(Scope.provide(scope)),
      );
      expect(Exit.isFailure(badTz)).toBe(true);
      if (Exit.isFailure(badTz)) {
        const err = Cause.findErrorOption(badTz.cause);
        expect(err._tag).toBe("Some");
        if (err._tag === "Some") {
          expect(err.value).toBeInstanceOf(EventServiceFailed);
        }
      }

      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(Layer.empty)),
  ));
