import { createServer } from "@emulators/core";
import {
  getLinearStore,
  type LinearWorkflowStateType,
  linearPlugin,
  seedFromConfig,
} from "@emulators/linear";
import { Effect, Schema } from "effect";
import {
  buildSchema,
  getOperationAST,
  getVariableValues,
  parse,
  validate,
} from "graphql";

export const API_KEY = "lin_api_test";

const states: Array<{ name: string; type: LinearWorkflowStateType }> = [
  { name: "Todo", type: "unstarted" },
  { name: "In Progress", type: "started" },
  { name: "Done", type: "completed" },
  { name: "Canceled", type: "canceled" },
];

const Request = Schema.Struct({
  query: Schema.String,
  variables: Schema.Record(Schema.String, Schema.Unknown),
});

const hasStateFilter = Schema.is(
  Schema.Struct({ state: Schema.Struct({ type: Schema.Unknown }) }),
);

/** Linear filters by `state.type`. The emulator has that filter in `state`. */
const forEmulator = ({ query, variables }: typeof Request.Type) => {
  const { filter } = variables;
  return hasStateFilter(filter)
    ? {
        query,
        variables: {
          ...variables,
          filter: { ...filter, state: filter.state.type },
        },
      }
    : { query, variables };
};

/** A reply in the form that Linear uses for errors. */
export const refusal = (status: number, code: string, message: string) =>
  Response.json({ errors: [{ message, extensions: { code } }] }, { status });

/** Serve `answer` on a free port until the scope closes. */
export const serve = (
  answer: (request: globalThis.Request) => Response | Promise<Response>,
) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  ).pipe(Effect.map((server) => `${server.url.href}graphql`));

/**
 * An emulated Linear workspace with the empty teams ENG and OPS. The emulator
 * takes any API key, and filters that Linear does not have. So each request is
 * first checked for the key, and against Linear's own schema.
 */
export const linearWorkspace = Effect.gen(function* () {
  const baseUrl = "https://linear.test";
  const { app, store } = createServer(linearPlugin, { baseUrl });
  seedFromConfig(store, baseUrl, {
    users: [{ email: "ada@linear.test", admin: true }],
    teams: [
      { key: "ENG", name: "Engineering", states },
      { key: "OPS", name: "Operations", states },
    ],
  });
  const { issues, workflowStates } = getLinearStore(store);

  const schema = buildSchema(
    yield* Effect.promise(() =>
      Bun.file(new URL("linear.graphql", import.meta.url)).text(),
    ),
  );
  const problemIn = ({ query, variables }: typeof Request.Type) => {
    const document = parse(query);
    const [problem] = validate(schema, document);
    const { variableDefinitions = [] } = getOperationAST(document) ?? {};
    return (
      problem ??
      getVariableValues(schema, variableDefinitions, variables).errors?.[0]
    );
  };

  const url = yield* serve(async (request) => {
    if (request.headers.get("authorization") !== API_KEY) {
      return refusal(401, "AUTHENTICATION_ERROR", "Authentication required");
    }
    const asked = Schema.decodeUnknownSync(Request)(await request.json());
    const problem = problemIn(asked);
    return problem === undefined
      ? await app.request(request.url, {
          method: "POST",
          headers: request.headers,
          body: JSON.stringify(forEmulator(asked)),
        })
      : refusal(400, "GRAPHQL_VALIDATION_FAILED", problem.message);
  });

  return {
    url,
    issues,
    /** Move an issue to another state, as a person does in Linear. */
    move: (identifier: string, type: LinearWorkflowStateType) => {
      const issue = issues.findOneBy("identifier", identifier);
      const state = workflowStates
        .all()
        .find((each) => each.team_id === issue?.team_id && each.type === type);
      if (issue === undefined || state === undefined) {
        throw new Error(`No ${identifier}, or its team has no ${type} state`);
      }
      issues.update(issue.id, { state_id: state.linear_id });
    },
  };
});
