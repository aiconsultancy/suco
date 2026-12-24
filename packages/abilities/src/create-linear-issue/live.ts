import { Effect, Schema } from "effect";
import {
  Linear,
  LINEAR_ISSUE_FIELDS,
  LinearIssue,
  LinearTeamNotFound,
} from "../../clients/linear/index.ts";
import { CreateLinearIssue } from "./contract.ts";

const FIND_TEAM = `
  query FindTeam($team: String!) {
    teams(first: 1, filter: { key: { eqIgnoreCase: $team } }) {
      nodes { id }
    }
  }
`;

const FoundTeam = Schema.Struct({
  teams: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({ id: Schema.String })),
  }),
});

const CREATE_ISSUE = `
  mutation CreateIssue($input: IssueCreateInput!) {
    issueCreate(input: $input) {
      issue { ${LINEAR_ISSUE_FIELDS} }
    }
  }
`;

const Created = Schema.Struct({
  issueCreate: Schema.Struct({ issue: LinearIssue }),
});

export const CreateLinearIssueLive = CreateLinearIssue.live(
  Effect.gen(function* () {
    const linear = yield* Linear;

    return Effect.fn(function* ({ team, ...issue }, { secrets }) {
      const key = yield* secrets.LINEAR_API_KEY;
      const { teams } = yield* linear.request(
        key,
        FIND_TEAM,
        { team },
        FoundTeam,
      );
      const [found] = teams.nodes;
      if (found === undefined) {
        return yield* LinearTeamNotFound.make({ team });
      }
      const { issueCreate } = yield* linear.request(
        key,
        CREATE_ISSUE,
        { input: { ...issue, teamId: found.id } },
        Created,
      );
      return issueCreate.issue;
    });
  }),
);
