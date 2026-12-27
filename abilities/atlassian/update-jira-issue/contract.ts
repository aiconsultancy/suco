import { Schema } from "effect";
import { Ability } from "suco";
import { RequestUncertain } from "suco/http";
import { ATLASSIAN, JiraConflict, Key, WikiText } from "../_atlassian/index.ts";

const { NonEmptyString, optionalKey, String } = Schema;

export class UpdateJiraIssue extends Ability("update-jira-issue", {
  description:
    "Move a Jira issue to another status, add a comment to it, or both. The status comes first. If it is not possible, there is no comment. Each call adds the comment again. In a service project, the customer can read it.",
  effect: "writes",
  input: {
    key: Key,
    status: optionalKey(
      NonEmptyString.annotate({
        description:
          "Its name, such as In Review, or the name of the step that leads there",
      }),
    ),
    comment: optionalKey(WikiText),
  },
  output: {
    url: String,
    status: String.annotate({
      description:
        "What it has now. A rule of Jira or a person can have changed it again",
    }),
    changed: Schema.Boolean,
  },
  ...ATLASSIAN,
  errors: [...ATLASSIAN.errors, RequestUncertain, JiraConflict],
}) {}
