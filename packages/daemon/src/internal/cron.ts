import { Cause, Cron, DateTime, Effect, Option, Schema } from "effect";
import { EventService, EventServiceFailed } from "suco/services";

/** A single named cron schedule definition. */
export const CronSchedule = Schema.Struct({
  cron: Schema.String.check(Schema.isNonEmpty()),
  timezone: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
});
export type CronSchedule = typeof CronSchedule.Type;

/** Configuration accepted by the built-in `cron` event service. */
export const CronConfig = Schema.Struct({
  schedules: Schema.Record(Schema.String, CronSchedule),
});
export type CronConfig = typeof CronConfig.Type;

/** Parse a schedule expression and optional IANA timezone into an Effect `Cron`. */
const parseSchedule = (
  name: string,
  entry: CronSchedule,
): Effect.Effect<Cron.Cron, EventServiceFailed> => {
  const tz =
    entry.timezone === undefined
      ? undefined
      : Option.getOrUndefined(DateTime.zoneMakeNamed(entry.timezone));
  if (entry.timezone !== undefined && tz === undefined) {
    return Effect.fail(
      EventServiceFailed.make({
        service: "cron",
        reason: `Schedule "${name}" has invalid timezone "${entry.timezone}".`,
      }),
    );
  }
  const parsed = Cron.parse(entry.cron, tz);
  if (parsed._tag === "Failure") {
    return Effect.fail(
      EventServiceFailed.make({
        service: "cron",
        reason: `Schedule "${name}" has invalid cron expression "${entry.cron}": ${parsed.failure.message}`,
      }),
    );
  }
  return Effect.succeed(parsed.success);
};

/** Built-in `cron` event service emitting `tick` for each named schedule. */
export const CronService = EventService("cron", {
  description:
    "Emit `tick` events for named cron schedules without replaying missed ticks.",
  config: {
    schedules: Schema.Record(Schema.String, CronSchedule),
  },
  events: {
    tick: {
      schedule: Schema.String,
      scheduledAt: Schema.String,
    },
  },
});

const runSchedule = Effect.fnUntraced(function* (
  name: string,
  schedule: Cron.Cron,
  emit: (payload: {
    readonly schedule: string;
    readonly scheduledAt: string;
  }) => Effect.Effect<void>,
) {
  while (true) {
    const now = yield* DateTime.now;
    const nowMillis = DateTime.toEpochMillis(now);
    const nextDate = Cron.next(schedule, nowMillis);
    const nextMillis = nextDate.getTime();
    const waitMillis = Math.max(0, nextMillis - nowMillis);

    yield* Effect.sleep(waitMillis);

    const wokeAt = DateTime.toEpochMillis(yield* DateTime.now);
    const nextAfterDue = Cron.next(schedule, nextMillis).getTime();
    // Emit once for ordinary wakeup jitter. Skip stale deadlines when already
    // at or past the following occurrence and recompute strictly from now.
    if (wokeAt >= nextAfterDue) {
      continue;
    }

    yield* emit({
      schedule: name,
      scheduledAt: nextDate.toISOString(),
    });
  }
});

/** Built-in `cron` service implementation backed by `Cron`, `DateTime`, and `Effect.sleep`. */
export const cronService = CronService.implement(
  Effect.fnUntraced(function* (config, runtime) {
    const entries = Object.entries(config.schedules);
    const parsedSchedules = yield* Effect.forEach(entries, ([name, entry]) =>
      parseSchedule(name, entry).pipe(
        Effect.map((schedule) => [name, schedule] as const),
      ),
    );

    yield* Effect.forEach(
      parsedSchedules,
      ([name, schedule]) =>
        runSchedule(name, schedule, (payload) =>
          runtime.emit("tick", payload),
        ).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              runtime.fail(`Schedule "${name}" failed: ${Cause.pretty(cause)}`),
          ),
          Effect.forkScoped,
        ),
      { discard: true },
    );
  }),
);
