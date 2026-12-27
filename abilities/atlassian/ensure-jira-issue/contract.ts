import { Schema } from "effect";
import { Ability } from "suco";
import { RequestUncertain } from "suco/http";
import { ATLASSIAN, JiraConflict, WikiText } from "../_atlassian/index.ts";

const { NonEmptyString, optionalKey, String } = Schema;

export class EnsureJiraIssue extends Ability("ensure-jira-issue", {
  description:
    "Return the open Jira issue with this summary in a project, or create it if there is none. Capital letters do not matter. It creates nothing if more than one has the summary, or if the project has more than 1000 open issues. Jira can need some seconds to find a new issue, so do not call it two times in a row.",
  effect: "writes",
  input: {
    project: String.check(Schema.isPattern(/^[A-Z][A-Z0-9_]*$/u)).annotate({
      description: "Its key, such as ENG",
    }),
    summary: NonEmptyString,
    issueType: optionalKey(
      NonEmptyString.annotate({ description: "Such as Bug. Default: Task" }),
    ),
    description: optionalKey(WikiText),
    labels: optionalKey(Schema.Array(NonEmptyString)),
  },
  output: { key: String, url: String, changed: Schema.Boolean },
  ...ATLASSIAN,
  errors: [...ATLASSIAN.errors, RequestUncertain, JiraConflict],
}) {}
