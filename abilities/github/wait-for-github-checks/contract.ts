import { Schema } from "effect";
import { Ability } from "suco";
import { GithubFailed, Repository } from "../_github/index.ts";

const seconds = (maximum: number, description: string) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum })).annotate({
      description,
    }),
  );

export class WaitForGithubChecks extends Ability("wait-for-github-checks", {
  description:
    "Wait until all checks of a GitHub pull request are done, it gets a new commit, or `timeoutSeconds` are over. Gives only the checks that did not pass, also those that were skipped or still wait.",
  effect: "reads",
  input: {
    repository: Repository,
    number: Schema.Int.check(Schema.isGreaterThan(0)),
    expected: Schema.NonEmptyString.pipe(
      Schema.Array,
      Schema.annotate({
        description:
          "Checks that must be there, by their name, or as `workflow / name`",
      }),
      Schema.optionalKey,
    ),
    timeoutSeconds: seconds(3600, "Default: 600"),
    pollSeconds: seconds(120, "Default: 15"),
  },
  output: {
    commit: Schema.NullOr(Schema.String).annotate({
      description: "Null if the time was up before the first answer",
    }),
    status: Schema.Literals([
      "passed",
      "failed",
      "timed out",
      "no checks",
      "new commit",
    ]),
    checks: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        state: Schema.String,
        url: Schema.optionalKey(Schema.String),
      }),
    ),
  },
  errors: [GithubFailed],
}) {}
