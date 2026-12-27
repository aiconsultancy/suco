import { Effect, Schema } from "effect";
import { makeExecute } from "suco/commands";

/** Nothing has changed. */
export class GithubFailed extends Schema.TaggedError<GithubFailed>()(
  "GithubFailed",
  { reason: Schema.String },
) {}
/** Nobody knows if it happened. Look on GitHub before you try again. */
export class GithubUncertain extends Schema.TaggedError<GithubUncertain>()(
  "GithubUncertain",
  { reason: Schema.String },
) {}

/** Neither part can start with a "-" or be a "..". */
export const Repository = Schema.String.check(
  Schema.isPattern(/^\w[\w.-]*\/(?!\.{1,2}$)[\w.][\w.-]*$/u),
).annotate({ description: "Its owner and its name, such as acme/api" });

const failed = (reason: string) => GithubFailed.make({ reason });
/** GitHub refused it, so nothing has changed. After 408 it can have happened. */
const isRefused = (stderr: string) => {
  // Only the last status is from `gh`. An earlier one is in the text of GitHub.
  const status = stderr.match(/\(HTTP \d{3}\)$/gmu)?.at(-1) ?? "";
  return /4(?!08)\d\d/u.test(status);
};

const makeGh = <E>(uncertain: (reason: string) => E) =>
  Effect.map(
    makeExecute,
    (execute) =>
      <A>(args: ReadonlyArray<string>, reply: Schema.Codec<A, string>) =>
        execute("gh", args, { env: { GH_HOST: "github.com" } }).pipe(
          // After a crash, it can have happened.
          Effect.mapError(({ reason }) =>
            reason.startsWith("NotFound")
              ? failed(`${reason}. Get gh from https://cli.github.com`)
              : uncertain(reason),
          ),
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () => Effect.fail(uncertain("No answer in 30 seconds")),
          }),
          Effect.filterOrFail(
            ({ exitCode }) => exitCode === 0,
            ({ stderr }) =>
              (isRefused(stderr) ? failed : uncertain)(stderr.trim()),
          ),
          Effect.flatMap(({ stdout }) =>
            Effect.mapError(Schema.decodeEffect(reply)(stdout), ({ message }) =>
              uncertain(`Suco cannot read the answer: ${message}`),
            ),
          ),
        ),
  );

/** Make a function that asks GitHub something with `gh`, and reads the answer. */
export const makeRead = makeGh(failed);

/** The same for a change. */
export const makeWrite = makeGh((reason) =>
  GithubUncertain.make({
    reason: `${reason}. It can have happened, so look on GitHub before you try again`,
  }),
);
