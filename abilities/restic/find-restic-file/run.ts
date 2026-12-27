import { Array, Effect, Schema } from "effect";
import { inTime, makeRestic, Snapshots } from "../_restic/index.ts";
import { FindResticFile, MOST } from "./contract.ts";

const { fromJsonString, optionalKey, String, Struct } = Schema;

const Match = Struct({
  path: String,
  type: String,
  size: optionalKey(Schema.Finite),
  mtime: Schema.DateTimeUtcFromString,
  // This one also changes if only the text or the rights of the file do.
  ctime: optionalKey(String),
  mode: optionalKey(Schema.Finite),
});
const Found = fromJsonString(
  Schema.Array(Struct({ snapshot: String, matches: Schema.Array(Match) })),
);

export const FindResticFileImplementation = FindResticFile.implement(
  Effect.map(makeRestic, (restic) =>
    Effect.fn(function* ({ pattern, host, timeoutSeconds }, { secrets }) {
      const hosts = host === undefined ? [] : [`--host=${host}`];
      const work = Effect.gen(function* () {
        const list = ["snapshots", ...hosts];
        const snapshots = yield* restic(secrets, list, Snapshots);
        const find = ["find", ...hosts, "--", pattern];
        const found = yield* restic(secrets, find, Found);

        const matches = snapshots.reply.toReversed().flatMap((snapshot) =>
          found.reply
            .filter((one) => one.snapshot === snapshot.id)
            .flatMap((one) => one.matches)
            .map((match) => ({ ...match, snapshot })),
        );
        const versions = Array.groupBy(
          matches,
          ({ snapshot: { hostname }, path, size, mtime, ctime, mode }) =>
            [hostname, path, size, mtime.epochMilliseconds, ctime, mode].join(
              "\0",
            ),
        );
        const all = Object.values(versions).map((same) => {
          const { snapshot: newest, path, type, size, mtime } = same[0];
          const { snapshot: oldest } = Array.lastNonEmpty(same);
          return {
            host: newest.hostname,
            path,
            type,
            size: size ?? null,
            changed: mtime,
            newest: { id: newest.id, time: newest.time },
            oldest: { id: oldest.id, time: oldest.time },
          };
        });
        return {
          searched: snapshots.reply.length,
          versions: all.slice(0, MOST),
          found: all.length,
          more: all.length > MOST,
          problem: found.problem ?? snapshots.problem,
        };
      });
      return yield* inTime(work, timeoutSeconds);
    }),
  ),
);
