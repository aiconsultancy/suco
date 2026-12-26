import { Effect, Schedule, Schema } from "effect";

/** What GitHub says about its latest build of a site. */
export const Build = Schema.Struct({
  commit: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  error: Schema.Struct({ message: Schema.NullOr(Schema.String) }),
});
export type Build = typeof Build.Type;

const PAUSE = "5 seconds";
/** After this many looks without a build of the commit, ask for one. */
const PATIENCE = 6;
const MOST = 120;

/**
 * Wait until GitHub has built `commit`, or failed to, and give its last answer. GitHub does not
 * notice each push: not one with the token of a workflow, for example.
 */
export const waitForBuild = <E>({
  commit,
  latest,
  request,
}: {
  readonly commit: string;
  readonly latest: Effect.Effect<Build, E>;
  readonly request: Effect.Effect<unknown, E>;
}): Effect.Effect<Build, E> => {
  const isOver = (build: Build) =>
    build.commit === commit &&
    (build.status === "built" || build.status === "errored");
  const look = (times: number) =>
    latest.pipe(
      Effect.repeat({
        until: isOver,
        schedule: Schedule.spaced(PAUSE),
        times,
      }),
    );
  return Effect.gen(function* () {
    const first = yield* look(PATIENCE);
    if (isOver(first)) {
      return first;
    }
    if (first.commit !== commit) {
      yield* request;
    }
    return yield* look(MOST);
  });
};
