import { Effect, Schema } from "effect";
import {
  LINEAR_ISSUE_FIELDS,
  LinearIssue,
  LinearTeamNotFound,
  makeRequest,
} from "../_linear/index.ts";
import { FindLinearIssues } from "./contract.ts";

const FIND_ISSUES = `
  query FindIssues($team: String!, $filter: IssueFilter, $after: String) {
    teams(first: 1, filter: { key: { eqIgnoreCase: $team } }) {
      nodes {
        issues(first: 50, after: $after, filter: $filter) {
          nodes { ${LINEAR_ISSUE_FIELDS} }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }
`;

const OPEN = { type: { nin: ["completed", "canceled", "duplicate"] } };

const Found = Schema.Struct({
  teams: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        issues: Schema.Struct({
          nodes: Schema.Array(LinearIssue),
          pageInfo: Schema.Struct({
            hasNextPage: Schema.Boolean,
            endCursor: Schema.NullOr(Schema.String),
          }),
        }),
      }),
    ),
  }),
});

export const FindLinearIssuesImplementation = FindLinearIssues.implement(
  Effect.gen(function* () {
    const request = yield* makeRequest;

    return Effect.fn(function* (
      { team, title, openOnly = false, ...page },
      { secrets },
    ) {
      const filter = {
        ...(title === undefined ? {} : { title: { eqIgnoreCase: title } }),
        ...(openOnly ? { state: OPEN } : {}),
      };
      const { teams } = yield* request(
        yield* secrets.LINEAR_API_KEY,
        FIND_ISSUES,
        { team, filter, ...page },
        Found,
      );
      const [found] = teams.nodes;
      if (found === undefined) {
        return yield* LinearTeamNotFound.make({ team });
      }
      const { nodes, pageInfo } = found.issues;
      return {
        issues: nodes,
        next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
      };
    });
  }),
);
