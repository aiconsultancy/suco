import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { GITLAB_SECRETS, Project } from "../_gitlab/index.ts";

/** Nothing has changed. */
export class GitlabIssueConflict extends Schema.TaggedError<GitlabIssueConflict>()(
  "GitlabIssueConflict",
  { reason: Schema.String },
) {}

export class EnsureGitlabIssue extends Ability("ensure-gitlab-issue", {
  description:
    "Return the open GitLab issue with this title in a project, or create it if there is none. Capital letters do not matter. It creates nothing if more than one has the title, or if the project has more than 1000 open issues.",
  effect: "writes",
  input: {
    project: Project,
    title: Schema.NonEmptyString,
    description: Schema.optionalKey(Schema.String),
    labels: Schema.NonEmptyString.pipe(Schema.Array, Schema.optionalKey),
  },
  output: { iid: Schema.Int, url: Schema.String, changed: Schema.Boolean },
  errors: [SecretMissing, GitlabIssueConflict, RequestFailed, RequestUncertain],
  secrets: GITLAB_SECRETS,
}) {}
