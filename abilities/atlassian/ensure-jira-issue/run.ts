import { Effect, Schema } from "effect";
import { JiraConflict, makeJira } from "../_atlassian/index.ts";
import { EnsureJiraIssue } from "./contract.ts";

const MOST = 1000;
const Created = Schema.fromJsonString(Schema.Struct({ key: Schema.String }));
const plain = (summary: string) => summary.trim().toLowerCase();

export const EnsureJiraIssueImplementation = EnsureJiraIssue.implement(
  Effect.map(makeJira, (connect) =>
    // greybeard: two calls at the same moment can both create the issue, because Jira has no conditional create.
    Effect.fn(function* (
      { project, summary, issueType = "Task", ...more },
      { secrets },
    ) {
      const jira = yield* connect(secrets.ATLASSIAN_API_TOKEN);
      const open = yield* jira.search(
        `project = "${project}" AND statusCategory != Done ORDER BY key`,
        MOST,
      );
      const [found, ...others] = open.issues.filter(
        (issue) => plain(issue.summary) === plain(summary),
      );
      if (open.more || others.length > 0) {
        return yield* JiraConflict.make({
          reason: open.more
            ? `${project} has more than ${MOST} open issues`
            : `More than one open issue has this summary: ${[found, ...others].map((one) => one?.key).join(", ")}`,
        });
      }
      if (found !== undefined) {
        return { key: found.key, url: found.url, changed: false };
      }
      const { key } = yield* jira.post(
        "/rest/api/2/issue",
        {
          fields: {
            project: { key: project },
            summary,
            issuetype: { name: issueType },
            ...more,
          },
        },
        Created,
      );
      return { key, url: jira.linkTo(key), changed: true };
    }),
  ),
);
