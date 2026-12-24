import { Effect, JsonSchema, Schema, SchemaRepresentation } from "effect";
import { serve } from "../../../linear/tests/fixtures/linear.ts";

export const TOKEN = "subspace-test-token";

/** A refusal in the form that Subspace uses. */
export const problem = (status: number, detail: string) =>
  Response.json({ type: "about:blank", status, detail }, { status });

/**
 * The parts of Subspace's own OpenAPI document that Suco uses, without references, from
 * https://github.com/aiconsultancy/subspace/blob/7fac69cc49e5f5af9c76a3b2c596b135e9b45d7b/subspace-api/openapi.json
 * If a request needs more, copy it from there.
 */
const Contract = Schema.Record(
  Schema.String,
  Schema.Struct({
    query: Schema.Record(
      Schema.String,
      Schema.Record(Schema.String, Schema.Unknown),
    ),
    body: Schema.optionalKey(
      Schema.Struct({
        required: Schema.Array(Schema.String),
        properties: Schema.Record(
          Schema.String,
          Schema.Record(Schema.String, Schema.Unknown),
        ),
      }),
    ),
  }),
);

const isValid = (schema: JsonSchema.JsonSchema, value: unknown) =>
  Schema.is(
    SchemaRepresentation.fromJsonSchemaDocument(
      JsonSchema.fromSchemaDraft2020_12(schema),
      { patterns: "apply" },
    ),
  )(value);

const Body = Schema.Record(Schema.String, Schema.Unknown);
type Body = typeof Body.Type;

const textOf = (value: unknown, other: string) =>
  typeof value === "string" ? value : other;

const STATES = [
  {
    id: "00000000-0000-4000-8000-00000000000a",
    name: "Todo",
    type: "unstarted",
  },
  {
    id: "00000000-0000-4000-8000-00000000000b",
    name: "In progress",
    type: "started",
  },
  {
    id: "00000000-0000-4000-8000-00000000000c",
    name: "Done",
    type: "completed",
  },
] as const;

const ADA = {
  id: "00000000-0000-4000-8000-0000000000aa",
  username: "lovelace",
  displayName: "Ada",
};

/** Ada is on the second page. */
const USERS = [
  ...Array.from({ length: 50 }, (_, index) => ({
    id: `00000000-0000-4000-8000-1000000000${String(index + 10)}`,
    username: `ada-${String(index)}`,
    displayName: "Ada",
  })),
  ADA,
];

const PROJECTS = [
  { id: "00000000-0000-4000-8000-000000000001", key: "NAV" },
  { id: "00000000-0000-4000-8000-000000000002", key: "OPS" },
];

/** As Suco sent it, with what Subspace adds. */
interface Decision extends Body {
  readonly identifier: string;
  readonly projectKey: string;
  readonly status: string;
  /** The identifiers of its issues. */
  readonly about: ReadonlyArray<string>;
}

interface Issue {
  readonly id: string;
  readonly identifier: string;
  readonly projectKey: string;
  readonly type: string;
  title: string;
  summary: string;
  description: string;
  state: (typeof STATES)[number];
  assignee: typeof ADA | null;
  parentId: string | null;
  priority: number;
  readonly blocked: false;
  version: number;
}

const PAGE = 50;

const pageOf = <Item>(items: ReadonlyArray<Item>, cursor: string | null) => {
  const start = Number(cursor ?? 0);
  const next = start + PAGE;
  return Response.json({
    items: items.slice(start, next),
    nextCursor: next < items.length ? String(next) : null,
  });
};

/**
 * An emulated Subspace with the empty projects NAV and OPS. Each request is first
 * checked for the token, and against Subspace's own description of its API.
 */
export const subspaceServer = Effect.gen(function* () {
  const contract = yield* Schema.decodeUnknownEffect(Contract)(
    yield* Effect.promise(() =>
      Bun.file(new URL("subspace.json", import.meta.url)).json(),
    ),
  );
  const issues: Array<Issue> = [];
  const created = new Map<unknown, Issue>();
  const decisions: Array<Decision> = [];
  const projects = PROJECTS.map((project) => ({
    ...project,
    name: project.key,
    description: null,
    status: "started",
    health: "onTrack",
    leadName: "Ada",
    targetDate: null,
  }));
  const comments: Array<{ body: unknown; createdAt: string; id: string }> = [];
  /** Each change that was asked for, as Suco sent it. */
  const sent: Array<Body> = [];
  const server = {
    /** Who the token belongs to. */
    kind: "human",
    /** How many answers get lost after the work is done. */
    lost: 0,
    accepts: (token: string): boolean => token === TOKEN,
  };

  const problemIn = (operation: string, url: URL, body: Body) => {
    const known = contract[operation];
    if (known === undefined) {
      return `${operation} does not exist`;
    }
    const query = [...new Set(url.searchParams.keys())].find((name) => {
      const schema = known.query[name];
      const values = url.searchParams.getAll(name);
      return (
        schema === undefined ||
        !(isValid(schema, values) || isValid(schema, values[0]))
      );
    });
    const { properties = {}, required = [] } = known.body ?? {};
    const field =
      required.find((name) => !(name in body)) ??
      Object.keys(body).find(
        (name) =>
          properties[name] === undefined ||
          !isValid(properties[name], body[name]),
      );
    const wrong = query ?? field;
    return wrong === undefined ? undefined : `${operation} refuses ${wrong}`;
  };

  const list = ({ searchParams: query }: URL) => {
    const text = query.get("q")?.toLowerCase() ?? "";
    const types = query.getAll("stateType");
    return pageOf(
      issues
        .filter(
          (issue) =>
            (query.get("project")?.toUpperCase() ?? issue.projectKey) ===
              issue.projectKey &&
            `${issue.title} ${issue.description}`
              .toLowerCase()
              .includes(text) &&
            (types.length === 0 || types.includes(issue.state.type)) &&
            (query.get("assignee") === null || issue.assignee !== null) &&
            (query.get("parent") ?? issue.parentId) === issue.parentId,
        )
        .toReversed(),
      query.get("cursor"),
    );
  };

  const create = (body: Body) => {
    const before = created.get(body["idempotencyKey"]);
    if (before !== undefined) {
      return before;
    }
    const projectKey =
      PROJECTS.find(({ id }) => id === body["projectId"])?.key ?? "";
    const number = issues.filter((each) => each.projectKey === projectKey);
    const issue: Issue = {
      id: `00000000-0000-4000-8000-${String(issues.length).padStart(12, "1")}`,
      identifier: `${projectKey}-${String(number.length + 1)}`,
      projectKey,
      type: textOf(body["type"], "issue"),
      title: String(body["title"]),
      summary: String(body["summary"]),
      description: String(body["description"]),
      state: STATES[0],
      assignee: null,
      parentId: typeof body["parentId"] === "string" ? body["parentId"] : null,
      priority: Number(body["priority"] ?? 0),
      blocked: false,
      version: 1,
    };
    issues.push(issue);
    created.set(body["idempotencyKey"], issue);
    return issue;
  };

  const update = (issue: Issue, body: Body) => {
    if (body["version"] !== issue.version) {
      return problem(409, "The issue version is stale.");
    }
    issue.title = textOf(body["title"], issue.title);
    issue.description = textOf(body["description"], issue.description);
    issue.summary = textOf(body["summary"], issue.summary);
    issue.priority = Number(body["priority"] ?? issue.priority);
    issue.state =
      STATES.find(({ id }) => id === body["stateId"]) ?? issue.state;
    if ("assigneeId" in body) {
      issue.assignee = body["assigneeId"] === ADA.id ? ADA : null;
    }
    if ("parentId" in body) {
      issue.parentId =
        body["parentId"] === null ? null : textOf(body["parentId"], "");
    }
    issue.version += 1;
    return Response.json(issue);
  };

  const ofIssue = (operation: string, issue: Issue, url: URL, body: Body) => {
    switch (operation) {
      case "GET /issues/{reference}":
        return Response.json({
          ...issue,
          parent:
            issue.parentId === null ? null : { identifier: issue.parentId },
          children: {
            items: issues.filter((each) => each.parentId === issue.identifier),
            nextCursor: null,
          },
        });
      case "PATCH /issues/{reference}":
        return update(issue, body);
      case "GET /issues/{reference}/comments":
        return pageOf(comments, url.searchParams.get("cursor"));
      default: {
        const comment = {
          id: String(comments.length),
          createdAt: "2026-12-24T10:00:00.000Z",
          body: body["body"],
          actualAuthor: ADA,
        };
        comments.push(comment);
        return Response.json(comment, { status: 201 });
      }
    }
  };

  const ofDecisions = (
    operation: string,
    name: string,
    { searchParams: query }: URL,
    body: Body,
  ) => {
    if (operation === "POST /decisions") {
      const project = PROJECTS.find(({ id }) => id === body["projectId"]);
      const linked = Array.isArray(body["issueIds"]) ? body["issueIds"] : [];
      const isAgent = server.kind === "agent";
      if (isAgent && linked.length > 1 && !("primaryIssueId" in body)) {
        return problem(400, "Choose the primary work issue for this proposal.");
      }
      if (isAgent && "assigneeId" in body) {
        return problem(400, "Let the API assign the decision.");
      }
      const decision: Decision = {
        context: "",
        why: "",
        alternatives: "",
        implications: "",
        selectedOptionId: null,
        customAnswer: null,
        answerNotes: null,
        ...body,
        projectKey: project?.key ?? "",
        identifier: `D-0000${String(decisions.length + 1)}-${String(project?.key)}`,
        status: textOf(body["status"], "proposed"),
        about: issues
          .filter(({ id }) => linked.includes(id))
          .map(({ identifier }) => identifier),
      };
      decisions.push(decision);
      return Response.json(decision, { status: 201 });
    }
    if (operation === "GET /decisions") {
      const issue = query.get("issue");
      return pageOf(
        decisions
          .toReversed()
          .filter(
            (each) =>
              (query.get("project") ?? each.projectKey) === each.projectKey &&
              (query.get("status") ?? each.status) === each.status &&
              (issue === null || each.about.includes(issue)) &&
              textOf(each["title"], "").includes(query.get("q") ?? "") &&
              (query.get("assignedToMe") === null ||
                each["assigneeId"] === ADA.id),
          ),
        query.get("cursor"),
      );
    }
    const decision = decisions.find(({ identifier }) => identifier === name);
    return decision === undefined
      ? problem(404, "Decision not found.")
      : Response.json(decision);
  };

  const ofProjects = (
    operation: string,
    name: string,
    { searchParams: query }: URL,
    body: Body,
  ) => {
    if (operation === "GET /projects") {
      return pageOf(
        projects.filter(
          ({ key, status }) =>
            key.includes(query.get("q")?.toUpperCase() ?? "") &&
            (query.get("status") ?? status) === status,
        ),
        query.get("cursor"),
      );
    }
    const project = projects.find(({ key }) => key === name.toUpperCase());
    if (project === undefined) {
      return problem(404, "Project not found.");
    }
    switch (operation) {
      case "GET /projects/{reference}/workflow-states":
        return pageOf(STATES, null);
      case "POST /projects/{reference}/updates":
        project.health = textOf(body["health"], "");
        return Response.json(
          { update: { id: "1", createdAt: "2026-12-24T10:00:00.000Z" } },
          { status: 201 },
        );
      default:
        return Response.json(project);
    }
  };

  const ofIssues = (operation: string, name: string, url: URL, body: Body) => {
    switch (operation) {
      case "GET /issues":
        return list(url);
      case "POST /issues/idempotent":
        return Response.json(create(body), { status: 201 });
      default: {
        const issue = issues.find(({ identifier }) => identifier === name);
        return issue === undefined
          ? problem(404, "Issue not found.")
          : ofIssue(operation, issue, url, body);
      }
    }
  };

  const answer = (operation: string, name: string, url: URL, body: Body) => {
    switch (/\/\w+/u.exec(operation)?.[0]) {
      case "/me":
        return Response.json({ ...ADA, userId: ADA.id, kind: server.kind });
      case "/users":
        return pageOf(USERS, url.searchParams.get("cursor"));
      case "/projects":
        return ofProjects(operation, name, url, body);
      case "/decisions":
        return ofDecisions(operation, name, url, body);
      default:
        return ofIssues(operation, name, url, body);
    }
  };

  const address = yield* serve(async (request) => {
    const url = new URL(request.url);
    const token = request.headers.get("authorization")?.replace("Bearer ", "");
    if (token === undefined || !server.accepts(token)) {
      return problem(401, "The bearer access token is invalid or expired.");
    }
    const [, collection, name = "", rest] =
      /^\/api\/v1\/(\w+)(?:\/([^/]+))?(\/.+)?$/u.exec(url.pathname) ?? [];
    const isFixed = name === "" || name === "idempotent";
    const path = isFixed ? name : `{reference}${rest ?? ""}`;
    const operation = `${request.method} /${String(collection)}${path === "" ? "" : `/${path}`}`;
    const body =
      request.method === "GET"
        ? {}
        : Schema.decodeUnknownSync(Body)(await request.json());
    const wrong = problemIn(operation, url, body);
    if (wrong !== undefined) {
      return problem(400, wrong);
    }
    if (request.method !== "GET") {
      sent.push(body);
    }
    const reply = answer(operation, decodeURIComponent(name), url, body);
    if (request.method !== "GET" && server.lost > 0) {
      server.lost -= 1;
      return problem(503, "Subspace is busy.");
    }
    return reply;
  });

  return { url: new URL(address).origin, issues, decisions, sent, server };
});
