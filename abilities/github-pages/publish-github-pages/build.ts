import { Effect, Schedule, Schema } from "effect";

/** What GitHub says about its latest build of a site. */
export const Build = Schema.Struct({
  /** The address of this build in the API. */
  url: Schema.NullOr(Schema.String),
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
 * notice each push: not one with the token of a workflow, for example. If `isNew` is false, the
 * commit was there before, so a build of it that failed was an earlier one, and gets a new try.
 */
export const waitForBuild = <E>({
  commit,
  isNew,
  latest,
  request,
}: {
  readonly commit: string;
  readonly isNew: boolean;
  readonly latest: Effect.Effect<Build, E>;
  readonly request: Effect.Effect<unknown, E>;
}): Effect.Effect<Build, E> => {
  const isOver = (build: Build) =>
    build.commit === commit &&
    (build.status === "built" || build.status === "errored");
  const look = (times: number, failed?: Build) =>
    latest.pipe(
      Effect.repeat({
        until: (build) => isOver(build) && build.url !== failed?.url,
        schedule: Schedule.spaced(PAUSE),
        times,
      }),
    );
  return Effect.gen(function* () {
    const first = yield* look(PATIENCE);
    const failed =
      !isNew && first.commit === commit && first.status === "errored"
        ? first
        : undefined;
    if (first.commit !== commit || failed !== undefined) {
      yield* request;
      return yield* look(MOST, failed);
    }
    return isOver(first) ? first : yield* look(MOST);
  });
};
