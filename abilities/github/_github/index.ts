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
/** HTTP status from `gh api --include` stdout or `(HTTP NNN)` at the end of stderr. */
const statusOf = (stdout: string, stderr: string): number | undefined => {
  const code =
    /^HTTP\/[\d.]+ (\d{3})\b/u.exec(stdout)?.[1] ??
    /\(HTTP (\d{3})\)\s*$/u.exec(stderr.trim())?.[1];
  return code === undefined ? undefined : Number(code);
};
/** 4xx except 408 means GitHub refused the request and changed nothing. */
const isRefused = (stdout: string, stderr: string) => {
  const status = statusOf(stdout, stderr);
  return (
    status !== undefined && status >= 400 && status < 500 && status !== 408
  );
};

const makeGh = <E>(uncertain: (reason: string) => E) =>
  Effect.map(
    makeExecute,
    (execute) =>
      <A>(args: ReadonlyArray<string>, reply: Schema.Codec<A, string>) =>
        execute("gh", args, { env: { GH_HOST: "github.com" } }).pipe(
          Effect.mapError(({ reason }) =>
            failed(`${reason}. Get gh from https://cli.github.com`),
          ),
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () => Effect.fail(uncertain("No answer in 30 seconds")),
          }),
          Effect.filterOrFail(
            ({ exitCode }) => exitCode === 0,
            ({ stdout, stderr }) =>
              (isRefused(stdout, stderr) ? failed : uncertain)(stderr.trim()),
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
