import { DateTime, Effect, FileSystem, Path } from "effect";
import { FindRepeatedWork } from "./contract.ts";
import { readHistory } from "./history.ts";
import { repeatedIn } from "./steps.ts";

/** More would be hard to choose from. */
const LIMIT = 15;

export const FindRepeatedWorkImplementation = FindRepeatedWork.implement(
  Effect.gen(function* () {
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

    return Effect.fn(function* ({ days = 30, minTimes = 5 }) {
      const since = (yield* DateTime.now).pipe(
        DateTime.subtract({ days }),
        DateTime.toEpochMillis,
      );
      const { ran, unreadable } = yield* readHistory(since).pipe(
        Effect.provideContext(context),
      );
      return {
        repeated: repeatedIn(ran, minTimes, LIMIT).map(
          ({ last, ...series }) => ({
            ...series,
            last: DateTime.formatIso(DateTime.makeUnsafe(last)),
          }),
        ),
        commands: ran.length,
        unreadable,
      };
    });
  }),
);
