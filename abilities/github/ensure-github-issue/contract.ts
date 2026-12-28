import { Schema } from "effect";
import { Ability } from "suco";
import { GithubFailed, GithubUncertain, Repository } from "../_github/index.ts";

export class EnsureGithubIssue extends Ability("ensure-github-issue", {
  description:
    "Return the GitHub issue with this title, or create it if there is none. Ignore case. Check open issues by default. Stop if more than one matches or the list exceeds 1000 issues.",
  effect: "writes",
  input: {
    repository: Repository,
    title: Schema.NonEmptyString,
    includeClosed: Schema.optionalKey(Schema.Boolean),
    body: Schema.optionalKey(Schema.String),
    labels: Schema.NonEmptyString.pipe(Schema.Array, Schema.optionalKey),
  },
  output: { number: Schema.Int, url: Schema.String, changed: Schema.Boolean },
  errors: [GithubFailed, GithubUncertain],
}) {}
