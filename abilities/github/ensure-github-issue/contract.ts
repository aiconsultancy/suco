import { Schema } from "effect";
import { Ability } from "suco";
import { GithubFailed, GithubUncertain, Repository } from "../_github/index.ts";

export class EnsureGithubIssue extends Ability("ensure-github-issue", {
  description:
    "Return the open GitHub issue with this title, or create it if there is none. Capital letters do not matter. It creates nothing if more than one has the title, or if the repository has more than 1000 open issues.",
  effect: "writes",
  input: {
    repository: Repository,
    title: Schema.NonEmptyString,
    body: Schema.optionalKey(Schema.String),
    labels: Schema.NonEmptyString.pipe(Schema.Array, Schema.optionalKey),
  },
  output: { number: Schema.Int, url: Schema.String, changed: Schema.Boolean },
  errors: [GithubFailed, GithubUncertain],
}) {}
