import { Effect, Schema } from "effect";

export const ALL = "All tests";
/**
 * In seconds. If a file of tests needs more on purpose, give it a limit of its own here, so that a reviewer
 * sees it.
 */
const LIMITS: Readonly<Record<string, number>> = {
  [ALL]: 180,
  // It starts a real Chrome more than 30 times, and that needs 38 seconds on GitHub.
  "tests/browser.test.ts": 60,
};
const FILE_LIMIT = 30;
/** With so many runs of `main` before it, the run of now is one of 20. */
export const BEFORE = 19;

/** The seconds of each file, and of `ALL`. */
export const Run = Schema.Record(Schema.String, Schema.Finite);
export type Run = typeof Run.Type;

const limitOf = (name: string) => LIMITS[name] ?? FILE_LIMIT;
const slowIn = (run: Run) =>
  Object.keys(run).filter((name) => (run[name] ?? 0) > limitOf(name));

/**
 * What is over its limit now, and was so before too, or is so again alone. One slow run is only an anomaly.
 * With the second of 20 runs, the P95 is over the limit. What is fast now is never a problem, so the change
 * that repairs a slow test can pass.
 */
export const findSlow = <E, R>(
  now: Run,
  before: ReadonlyArray<Run>,
  runAlone: (file: string) => Effect.Effect<Run, E, R>,
) =>
  Effect.filter(slowIn(now), (name) => {
    if (before.some((run) => slowIn(run).includes(name))) {
      return Effect.succeed(true);
    }
    return name === ALL
      ? Effect.succeed(false)
      : runAlone(name).pipe(Effect.map((run) => slowIn(run).includes(name)));
  }).pipe(
    Effect.map((names) =>
      names.map(
        (name) =>
          `${name}: ${(now[name] ?? 0).toFixed(1)} s, and not for the first time. The limit is ${limitOf(name)} s. Make it faster, or change its limit in tools/check/times.ts and say why.`,
      ),
    ),
  );
