import { DateTime, Duration, Effect, Schema } from "effect";
import { inTime, makeRestic, Snapshots } from "../_restic/index.ts";
import { ReadResticBackups } from "./contract.ts";

const { fromJsonString, String, Struct } = Schema;

const Lock = fromJsonString(
  Struct({
    time: Schema.DateTimeUtcFromString,
    hostname: String,
    exclusive: Schema.Boolean,
  }),
);
/** Without it, the check did not come to its end. */
const Checked = fromJsonString(
  Struct({ message_type: Schema.Literal("summary") }),
);
const CHECKS = {
  structure: {
    args: ["check"],
    fine: "all parts are there, but nobody read them",
  },
  data: { args: ["check", "--read-data"], fine: "all data can be read" },
} as const;

export const ReadResticBackupsImplementation = ReadResticBackups.implement(
  Effect.map(makeRestic, (restic) =>
    Effect.fn(function* (
      { maxAgeHours = 26, check, timeoutSeconds },
      { secrets },
    ) {
      const work = Effect.gen(function* () {
        // Its cache can still have a snapshot that is damaged in the repository.
        const list = ["snapshots", "--no-cache"];
        const snapshots = yield* restic(secrets, list, Snapshots);
        const { reply: ids } = yield* restic(
          secrets,
          ["list", "locks"],
          String,
        );
        const [locks, unreadable] = yield* Effect.partition(
          ids.split("\n").filter(Boolean),
          (id) => restic(secrets, ["cat", "lock", id], Lock),
          { concurrency: 4 },
        );
        const checked =
          check &&
          (yield* restic(secrets, CHECKS[check].args, Checked, [0, 1]));

        const now = yield* DateTime.now;
        const hoursSince = (time: DateTime.Utc) =>
          time.pipe(DateTime.distance(now), Duration.toHours);
        // A clock can be a little ahead. With more, a snapshot would look new for ever.
        const isAhead = ({ time }: { readonly time: DateTime.Utc }) =>
          hoursSince(time) < -1;
        // The oldest comes first, so the newest of each host and its folders stays in the map.
        const newest = new Map(
          snapshots.reply
            .filter((one) => !isAhead(one))
            .map((one) => [[one.hostname, ...one.paths].join("\0"), one]),
        );
        const problems = [
          snapshots.reply.length === 0 && "There is no snapshot, so no backup",
          ...snapshots.reply
            .filter(isAhead)
            .map(
              ({ id, hostname, time }) =>
                `The time of snapshot ${id.slice(0, 8)} of ${hostname} is in the future: ${DateTime.formatIso(time)}`,
            ),
          snapshots.problem,
          ...unreadable.map(({ reason }) => reason),
          checked?.problem,
        ];
        return {
          backups: [...newest.values()].map((one) => ({
            host: one.hostname,
            paths: one.paths,
            lastId: one.id,
            lastTime: one.time,
            ageHours: Math.round(hoursSince(one.time) * 10) / 10,
            overdue: hoursSince(one.time) > maxAgeHours,
            sizeBytes: one.summary?.total_bytes_processed ?? null,
          })),
          locks: locks.map(({ reply: { hostname, time, exclusive } }) => ({
            host: hostname,
            time,
            exclusive,
            old: hoursSince(time) > 0.5,
          })),
          check:
            checked?.exitCode === 1
              ? ("damaged" as const)
              : ((check && CHECKS[check].fine) ?? ("not checked" as const)),
          problem: problems.filter(Boolean).join("\n") || null,
        };
      });
      return yield* inTime(work, timeoutSeconds);
    }),
  ),
);
