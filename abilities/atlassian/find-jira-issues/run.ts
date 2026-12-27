import { Effect } from "effect";
import { makeJira } from "../_atlassian/index.ts";
import { FindJiraIssues } from "./contract.ts";

export const FindJiraIssuesImplementation = FindJiraIssues.implement(
  Effect.map(makeJira, (connect) =>
    Effect.fn(function* ({ jql, limit = 25 }, { secrets }) {
      const { search } = yield* connect(secrets.ATLASSIAN_API_TOKEN);
      return yield* search(jql, limit);
    }),
  ),
);
