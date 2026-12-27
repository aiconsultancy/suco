import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunServices from "@effect/platform-bun/BunServices";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { RunLog } from "suco/runs";
import { ReadAzureDevopsPipelineFailure } from "../abilities/azure-devops/read-azure-devops-pipeline-failure/contract.ts";
import { ReadAzureDevopsPipelineFailureImplementation } from "../abilities/azure-devops/read-azure-devops-pipeline-failure/run.ts";
import { addFor } from "./fixtures/add.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const TOKEN = "token-of-nobody-0123456789";
const BASIC = btoa(`:${TOKEN}`);
/** The project has a space and an umlaut. */
const PROJECT = "Größe 1";
const FAILURE = "read-azure-devops-pipeline-failure";
const FIND = "find-azure-devops-work-items";
const READ = "read-azure-devops-work-item";

interface Part {
  readonly id: string;
  readonly parentId?: string;
  readonly type: string;
  readonly name: string;
  readonly result?: string | null;
  readonly finishTime?: string | null;
  readonly errorCount?: number;
  readonly issues?: ReadonlyArray<{
    readonly type: string;
    readonly message: string;
    readonly data?: { readonly logFileLineNumber: string };
  }>;
  readonly log?: { readonly id: number } | null;
}
interface Run {
  readonly id: number;
  readonly pipeline: string;
  readonly branch: string;
  readonly status?: string;
  readonly result?: string;
  readonly mistakes?: ReadonlyArray<string>;
  /** Without them, nothing has started. */
  readonly parts?: ReadonlyArray<Part>;
}
const at = (second: number) =>
  `2026-12-27T10:00:${String(second).padStart(2, "0")}.1234567Z`;
const error = (message: string) => ({ type: "error", message });
/** The agent also writes each error into the log, and says in which line. */
const errorAt = (line: number, message: string) => ({
  ...error(message),
  data: { logFileLineNumber: String(line) },
});
/** One job of one stage, as Azure Pipelines makes them if the YAML names none. */
const job = (
  id: string,
  result: string,
  steps: ReadonlyArray<Part>,
  issues: Part["issues"] = [],
): ReadonlyArray<Part> => [
  // The API gives the parts in no order.
  ...steps.map((step) => ({ ...step, parentId: id })),
  {
    id,
    parentId: `${id}-phase`,
    type: "Job",
    name: "Linux",
    result,
    finishTime: at(50),
    issues,
    log: null,
  },
  {
    id: `${id}-phase`,
    parentId: `${id}-stage`,
    type: "Phase",
    name: "Linux",
    result,
    finishTime: at(51),
    log: null,
  },
  { id: `${id}-stage`, type: "Stage", name: "__default", result },
];
const TESTS: Part = {
  id: "t2",
  type: "Task",
  name: "Run tests",
  result: "failed",
  finishTime: at(20),
  log: { id: 7 },
  issues: [
    { type: "warning", message: "Old Node" },
    errorAt(4, "Bash exited with code '1'."),
  ],
};
const BUILD: Part = {
  id: "t1",
  type: "Task",
  name: "Build",
  result: "succeeded",
  finishTime: at(10),
  log: { id: 6 },
  issues: [],
};
const FAILED: Run = {
  id: 12,
  pipeline: "CI",
  branch: "refs/heads/main",
  result: "failed",
  parts: job("a", "failed", [BUILD, TESTS]),
};
const line = (text: string) => `${at(19)} ${text}`;
const LOG = [
  `\uFEFF${line("##[section]Starting: Run tests")}`,
  line("\u001B[31m1 test failed\u001B[0m"),
  line("##[error]expected 200, got 500"),
  line("##[error]Bash exited with code '1'."),
];

interface Item {
  readonly id: number;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly relations?: ReadonlyArray<object>;
  /** The oldest first. An empty one was deleted. */
  readonly comments?: ReadonlyArray<string>;
  /** A query finds it, but this user cannot read it. */
  readonly isSecret?: boolean;
}
const person = (displayName: string) => ({
  displayName,
  id: "d291b0c4-a05c-4ea6-8df1-4b41d5f39eff",
  uniqueName: "ada@example.com",
});
const item = (id: number, title: string, fields = {}): Item => ({
  id,
  fields: {
    "System.AreaPath": PROJECT,
    "System.TeamProject": PROJECT,
    "System.WorkItemType": "User Story",
    "System.State": "Active",
    "System.Title": title,
    ...fields,
  },
});

const world: {
  runs: ReadonlyArray<Run>;
  logs: Record<string, ReadonlyArray<string>>;
  items: ReadonlyArray<Item>;
  wiql: object | undefined;
  asked: Array<{ path: string; query: string; body: unknown }>;
  /** What a request gets in place of the answer, if a part of its path is this. */
  instead: Record<string, () => Response | Promise<Response>>;
} = { runs: [], logs: {}, items: [], wiql: undefined, asked: [], instead: {} };
beforeEach(() => {
  world.runs = [FAILED];
  world.logs = { "12/7": LOG };
  world.items = [item(1, "Pay by card"), item(2, "Pay by invoice")];
  world.wiql = undefined;
  world.asked = [];
  world.instead = {};
});

const refuse = (status: number, message: string) =>
  Response.json(
    { $id: "1", innerException: null, message, typeKey: "X", errorCode: 0 },
    { status },
  );
const signIn = (status: number) =>
  new Response(
    "\r\n\r\n<!DOCTYPE html PUBLIC>\r\n<html><title>Azure DevOps Services | Sign In</title></html>",
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        ...(status === 302 && {
          location: "https://spsprodweu1.vssps.visualstudio.com/_signin",
        }),
      },
    },
  );
const listOf = (value: ReadonlyArray<unknown>) =>
  Response.json({ count: value.length, value });
const buildOf = ({ id, pipeline, branch, mistakes = [], ...run }: Run) => ({
  id,
  buildNumber: `20261227.${id}`,
  status: run.status ?? "completed",
  ...(run.result === undefined ? {} : { result: run.result }),
  queueTime: at(1),
  sourceBranch: branch,
  sourceVersion: "3f786850",
  definition: { id: pipeline.length, name: pipeline, path: "\\" },
  repository: { id: "x", type: "TfsGit", name: "api" },
  validationResults: mistakes.map((message) => ({ result: "error", message })),
});

const builds = (path: string, params: URLSearchParams) => {
  const [, id = "", part = "", log = ""] = path.split("/");
  if (id === "") {
    const branch = params.get("branchName");
    const found = world.runs.filter((run) => run.branch === branch);
    return listOf(
      found
        .toSorted((one, other) =>
          params.get("queryOrder") === "queueTimeDescending"
            ? other.id - one.id
            : one.id - other.id,
        )
        .slice(0, Number(params.get("$top")))
        .map(buildOf),
    );
  }
  const run = world.runs.find((one) => String(one.id) === id);
  if (run === undefined) {
    return refuse(404, `The requested build ${id} could not be found.`);
  }
  if (part === "timeline") {
    return run.parts === undefined
      ? new Response(null, { status: 204 })
      : Response.json({ id, changeId: 1, records: run.parts });
  }
  return part === "logs"
    ? listOf(
        (world.logs[`${id}/${log}`] ?? []).slice(
          Number(params.get("startLine")),
        ),
      )
    : Response.json(buildOf(run));
};

const workItems = (path: string, params: URLSearchParams) => {
  if (path === "/wiql") {
    const found = world.items.slice(0, Number(params.get("$top")));
    return Response.json(
      world.wiql ?? {
        queryType: "flat",
        asOf: at(1),
        workItems: found.map(({ id }) => ({ id, url: `x/${id}` })),
      },
    );
  }
  if (path === "/workitems") {
    const listIn = (name: string) => (params.get(name) ?? "").split(",");
    const fields = listIn("fields");
    if (!params.get("ids")) {
      return refuse(400, "The request has no IDs");
    }
    // In the order of their numbers, and not in that of the question.
    const readable = world.items.filter(({ isSecret }) => !isSecret);
    const known = new Set(readable.map(({ id }) => String(id)));
    const missing = listIn("ids").filter((id) => !known.has(id));
    if (missing.length > 0 && params.get("errorPolicy") !== "omit") {
      return refuse(404, `TF401232: Work item ${String(missing[0])} is away`);
    }
    return listOf([
      ...missing.map(() => null),
      ...readable
        .filter(({ id }) => listIn("ids").includes(String(id)))
        .toSorted((one, other) => one.id - other.id)
        .map((one) => ({
          id: one.id,
          rev: 1,
          fields: Object.fromEntries(
            Object.entries(one.fields).filter(([name]) =>
              fields.includes(name),
            ),
          ),
        })),
    ]);
  }
  const [, , id, part] = path.split("/");
  const one = world.items.find((other) => String(other.id) === id);
  if (one === undefined) {
    return refuse(
      404,
      `TF401232: Work item ${String(id)} does not exist, or you do not have permissions to read it.`,
    );
  }
  const { comments = [], relations, ...rest } = one;
  if (part !== "comments") {
    const withLinks = params.get("$expand") === "relations" && { relations };
    return Response.json({ ...rest, rev: 3, ...withLinks });
  }
  // The token names a comment, so it stays right if others come or go.
  const before = Number(params.get("continuationToken") ?? Infinity);
  const all = comments
    .map((text, i) => ({ id: i + 1, text }))
    .filter(({ id: number, text }) => number < before && text !== "");
  const page = (params.get("order") === "desc" ? all.toReversed() : all).slice(
    0,
    Number(params.get("$top")),
  );
  const last = page.at(-1)?.id;
  return Response.json({
    totalCount: comments.length,
    count: page.length,
    ...(page.length < all.length && { continuationToken: String(last) }),
    comments: page.map(({ text }) => ({
      workItemId: one.id,
      text,
      createdBy: person("Bob"),
      createdDate: at(5),
    })),
  });
};

/** An organization, with the forms of the REST documentation of December 2026. */
const answer = async (request: Request) => {
  const { pathname, searchParams } = new URL(request.url);
  const path = decodeURIComponent(pathname);
  const body: unknown = request.method === "POST" ? await request.json() : null;
  world.asked.push({ path, query: searchParams.toString(), body });
  const key = Object.keys(world.instead).find((part) => path.includes(part));
  const instead = key === undefined ? undefined : world.instead[key];
  if (instead) {
    return instead();
  }
  if (request.headers.get("authorization") !== `Basic ${BASIC}`) {
    return signIn(203);
  }
  const version = path.endsWith("/comments") ? "6.0-preview.3" : "6.0";
  if (searchParams.get("api-version") !== version) {
    return refuse(400, "The requested version is under preview, or not known");
  }
  if (path.includes("/_apis/wit/")) {
    return workItems(
      path.replace(/^\/example(?:\/[^/]+)?\/_apis\/wit/u, ""),
      searchParams,
    );
  }
  const inProject = `/example/${PROJECT}/_apis/build/builds`;
  return path.startsWith(inProject)
    ? builds(path.slice(inProject.length), searchParams)
    : refuse(404, "VS800075: The project does not exist");
};
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
const BASE = `http://127.0.0.1:${String(server.port)}/example`;
const WEB = `${BASE}/${encodeURIComponent(PROJECT)}`;

const home = mkdtempSync(join(tmpdir(), "suco-azure-devops-"));
beforeAll(() => addFor(home, "azure-devops"));
afterAll(async () => {
  rmSync(home, { recursive: true, force: true });
  await server.stop(true);
});

const run = async (
  name: string,
  input: object,
  env: Readonly<Record<string, string | undefined>> = {},
  speed = 1,
) => {
  const { output, text } = await runAbility(name, input, {
    folder: home,
    env: { AZURE_DEVOPS_URL: `${BASE}/`, AZURE_DEVOPS_TOKEN: TOKEN, ...env },
    speed,
  });
  // No form of the token, and no email address.
  for (const secret of [TOKEN, BASIC, BASIC.slice(0, 20), "ada@example.com"]) {
    expect(text).not.toContain(secret);
  }
  return output;
};
const why = (of: object, more = {}) =>
  run(FAILURE, { project: PROJECT, of, ...more });
const failure = (reason: string, more = {}) => ({
  error: {
    _tag: "RequestFailed",
    reason: expect.stringContaining(reason),
    ...more,
  },
});

test("a run says which step failed, with its errors and the end of its log", async () => {
  const run12 = {
    id: 12,
    pipeline: "CI",
    repository: "api",
    branch: "refs/heads/main",
    commit: "3f786850",
    queued: at(1),
    status: "completed",
    result: "failed",
    problems: [],
    url: `${WEB}/_build/results?buildId=12`,
  };
  const step = { run: 12, name: "Linux / Run tests", result: "failed" };
  expect(await why({ run: 12 })).toEqual({
    runs: [run12],
    moreRuns: false,
    failedSteps: [
      { ...step, errors: ["Bash exited with code '1'."], moreErrors: false },
    ],
    more: false,
  });
  expect(await why({ run: 12 }, { logs: true })).toMatchObject({
    failedSteps: [
      {
        ...step,
        log: "##[section]Starting: Run tests\n1 test failed\n##[error]expected 200, got 500\n##[error]Bash exited with code '1'.",
        truncated: false,
      },
    ],
  });
  expect(await why({ run: 13 })).toMatchObject(
    failure("The requested build 13 could not be found", { status: 404 }),
  );
});

test("a branch or a pull request gives the newest run of each pipeline", async () => {
  world.runs = [
    FAILED,
    { ...FAILED, id: 11 },
    { ...FAILED, id: 14, pipeline: "Nightly", result: "succeeded" },
    { ...FAILED, id: 15, branch: "refs/heads/feature/a" },
    { ...FAILED, id: 16, branch: "refs/pull/8/merge" },
  ];
  const ids = async (of: object) =>
    Schema.decodeUnknownSync(
      Schema.Struct({ runs: Schema.Array(Schema.Struct({ id: Schema.Int })) }),
    )(await why(of)).runs.map(({ id }) => id);
  expect(await ids({ branch: "main" })).toEqual([14, 12]);
  expect(await ids({ branch: "refs/heads/main" })).toEqual([14, 12]);
  expect(await ids({ branch: "feature/a" })).toEqual([15]);
  expect(await ids({ branch: "refs/pull/8/merge" })).toEqual([16]);
  // Nobody looks into a run that is fine.
  expect(world.asked.some(({ path }) => path.includes("/14/"))).toBe(false);
  expect(await why({ branch: "gone" })).toEqual({
    runs: [],
    moreRuns: false,
    failedSteps: [],
    more: false,
  });
  world.runs = Array.from({ length: 101 }, (_, i) => ({
    ...FAILED,
    id: i + 1,
  }));
  expect(await why({ branch: "main" })).toMatchObject({
    runs: [{ id: 101 }],
    moreRuns: true,
  });
});

test("a short list of runs can have more, and says it only in a header", async () => {
  world.instead["/builds"] = () =>
    Response.json(
      { count: 1, value: [buildOf({ ...FAILED, result: "succeeded" })] },
      { headers: { "x-ms-continuationtoken": at(1) } },
    );
  expect(await why({ branch: "main" })).toMatchObject({
    runs: [{ id: 12 }],
    moreRuns: true,
  });
});

test("a job says why it stopped, if its steps do not say it", async () => {
  const late = error("The job ran longer than the maximum time of 60 minutes.");
  const step = { ...TESTS, result: "canceled", issues: [], log: null };
  world.runs = [
    {
      ...FAILED,
      parts: [
        ...job("a", "canceled", [step], [late]),
        ...job("b", "failed", [{ ...TESTS, id: "b2" }]),
        // Azure Pipelines goes on after this one.
        ...job("c", "succeededWithIssues", [
          { ...TESTS, id: "c1", name: "Lint", result: "succeededWithIssues" },
          { ...BUILD, id: "c2", result: "succeededWithIssues" },
          { ...BUILD, id: "c3", result: "skipped" },
        ]),
      ],
    },
  ];
  const steps = [
    { name: "Linux / Run tests", result: "canceled", errors: [] },
    { name: "Linux / Run tests", result: "failed" },
    { name: "Linux / Lint", result: "succeededWithIssues" },
    { name: "Linux", result: "canceled", errors: [late.message] },
  ];
  expect(await why({ run: 12 })).toMatchObject({ failedSteps: steps });
  expect(await why({ run: 12 }, { logs: true })).toMatchObject({
    failedSteps: [
      { ...steps[0], problem: "Azure DevOps has no log of it" },
      { log: expect.stringContaining("1 test failed") },
      {},
      {},
    ],
  });
});

test("a run that could not start says why, and one that waits is no failure", async () => {
  const mistake =
    "/azure-pipelines.yml (Line: 3, Col: 1): Unexpected value 'step'";
  const { parts: _, ...bare } = FAILED;
  world.runs = [
    { ...bare, mistakes: [mistake] },
    {
      id: 13,
      pipeline: "Waits",
      branch: "refs/heads/main",
      status: "notStarted",
    },
  ];
  expect(await why({ branch: "main" })).toMatchObject({
    runs: [
      { id: 13, status: "notStarted", result: null, problems: [] },
      { id: 12, result: "failed", problems: [mistake] },
    ],
    failedSteps: [],
  });
  // Something else went wrong, so nobody knows what failed.
  world.instead["/timeline"] = () => refuse(403, "Access denied");
  expect(await why({ branch: "main" })).toMatchObject(
    failure("Access denied", { status: 403 }),
  );
});

test("a long log gives only its end, and no part of the token", async () => {
  // The cut of the text is in the middle of the token.
  const end = `${TOKEN}${"z".repeat(3990)}`;
  world.logs = {
    "12/7": [...Array.from({ length: 5000 }, (_, i) => `${i}`), end].map(line),
  };
  const issues = [
    errorAt(4000, "too early"),
    errorAt(5001, `${TOKEN} \u001B[31m${"é".repeat(2000)}`),
  ];
  // Azure Pipelines keeps only the first ones, but counts them all.
  const step = { ...TESTS, issues, errorCount: 11 };
  world.runs = [{ ...FAILED, parts: job("a", "failed", [step]) }];
  expect(await why({ run: 12 }, { logs: true })).toMatchObject({
    failedSteps: [
      {
        errors: ["too early", `<redacted> ${"é".repeat(989)}`],
        moreErrors: true,
        log: `<redacted>${"z".repeat(3990)}`,
        truncated: true,
      },
    ],
  });
  expect(world.asked.at(-1)?.query).toContain("startLine=4001");

  world.instead["/logs/7"] = () => refuse(500, "Storage is away");
  expect(
    await run(
      FAILURE,
      { project: PROJECT, of: { run: 12 }, logs: true },
      {},
      20,
    ),
  ).toMatchObject({
    failedSteps: [
      { result: "failed", problem: expect.stringContaining("Storage is away") },
    ],
  });
});

test("a secret in a log is hidden, also over many lines and with colours", async () => {
  // In two parts, because a scanner looks for keys in this repository.
  const key = (what: string) => `-----${what} RSA PRIVATE ${"KEY"}-----`;
  world.logs = {
    "12/7": [
      "Deploy",
      key("BEGIN"),
      "of-nobody".repeat(600),
      key("END"),
      "DB_\u001B[31mPASSWORD=of-nobody-1\u001B[0m",
      "invalid token: signature is invalid",
    ].map(line),
  };
  const issues = [errorAt(6, "curl --api-key of-nobody-1 failed")];
  world.runs = [
    { ...FAILED, parts: job("a", "failed", [{ ...TESTS, issues }]) },
  ];
  expect(await why({ run: 12 }, { logs: true })).toMatchObject({
    failedSteps: [
      {
        errors: ["curl --api-key <hidden> failed"],
        log: "Deploy\n<key>\nDB_PASSWORD=<hidden>\ninvalid token: signature is invalid",
        truncated: false,
      },
    ],
  });
});

test("only ten steps are there, and it says that there are more", async () => {
  const parts = (count: number) =>
    job(
      "a",
      "failed",
      Array.from({ length: count }, (_, i) => ({ ...TESTS, id: `s${i}` })),
    );
  world.runs = [{ ...FAILED, parts: parts(10) }];
  expect(await why({ run: 12 })).toMatchObject({
    failedSteps: { length: 10 },
    more: false,
  });
  world.runs = [{ ...FAILED, parts: parts(11) }];
  expect(await why({ run: 12 })).toMatchObject({
    failedSteps: { length: 10 },
    more: true,
  });
});

test("the name of a project stays in its place", async () => {
  for (const project of ["_apis", "..", ""]) {
    expect(await run(FAILURE, { project, of: { run: 1 } })).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }
  expect(world.asked).toEqual([]);
  const project = "a/../b?c=d#e";
  expect(await run(FAILURE, { project, of: { run: 1 } })).toMatchObject(
    failure("The project does not exist"),
  );
  expect(world.asked).toMatchObject([
    { path: `/example/${project}/_apis/build/builds/1` },
  ]);
});

test("a query gives its items in its own order, and says if there are more", async () => {
  world.items = [
    item(9, "Pay by card", { "System.AssignedTo": person("Ada") }),
    item(2, "Pay by invoice"),
    item(5, "Refund"),
  ];
  const wiql = `SELECT [System.Id] FROM WorkItems WHERE [System.Title] = "it's"`;
  expect(await run(FIND, { wiql, limit: 2 })).toEqual({
    items: [
      {
        id: 9,
        type: "User Story",
        title: "Pay by card",
        state: "Active",
        assignee: "Ada",
        project: PROJECT,
        url: `${BASE}/_workitems/edit/9`,
      },
      expect.objectContaining({ id: 2, assignee: null }),
    ],
    unreadable: [],
    more: true,
  });
  const [question, details] = world.asked;
  expect(question?.body).toEqual({ query: wiql });
  expect(Object.fromEntries(new URLSearchParams(details?.query))).toMatchObject(
    { ids: "9,2", asOf: at(1) },
  );
  expect(await run(FIND, { wiql, limit: 3 })).toMatchObject({ more: false });
  world.items = [];
  expect(await run(FIND, { wiql })).toEqual({
    items: [],
    unreadable: [],
    more: false,
  });
});

test("an item that the query finds, but nobody can read, is not missing without a word", async () => {
  const secret = { ...item(5, "Secret"), isSecret: true };
  const wiql = "SELECT [System.Id] FROM WorkItems";
  world.items = [secret, item(2, "Pay by invoice")];
  expect(await run(FIND, { wiql })).toMatchObject({
    items: [{ id: 2 }],
    unreadable: [5],
    more: false,
  });
  world.items = [secret];
  expect(await run(FIND, { wiql })).toEqual({
    items: [],
    unreadable: [5],
    more: false,
  });
});

test("a person can also be a text, and only the name comes out", async () => {
  world.items = [
    item(3, "Old server", {
      "System.AssignedTo": "Ada Lovelace <ada@example.com>",
      "System.CreatedBy": "Bob <EXAMPLE\\bob>",
      "Custom.Text": "It fails <br>",
      "Microsoft.VSTS.TCM.ReproSteps": "Forward to <support@example.com>",
      "Custom.Owner": person("Bob"),
      "Custom.ReportedBy": "Eve <eve@example.com>",
      "Microsoft.VSTS.Common.ClosedBy": "Eve <eve@example.com>",
    }),
  ];
  const wiql = "SELECT [System.Id] FROM WorkItems";
  expect(await run(FIND, { wiql })).toMatchObject({
    items: [{ assignee: "Ada Lovelace" }],
  });
  expect(await run(READ, { id: 3 })).toMatchObject({
    assignee: "Ada Lovelace",
    fields: {
      "System.CreatedBy": "Bob",
      "Custom.Text": "It fails <br>",
      "Microsoft.VSTS.TCM.ReproSteps": "Forward to <support@example.com>",
      "Custom.Owner": "Bob",
      "Custom.ReportedBy": "Eve <eve@example.com>",
      "Microsoft.VSTS.Common.ClosedBy": "Eve",
    },
  });
});

test("a query for links or with a mistake is an error, and no empty list", async () => {
  world.wiql = { queryType: "tree", asOf: at(1), workItemRelations: [] };
  const wiql = "SELECT [System.Id] FROM WorkItemLinks";
  expect(await run(FIND, { wiql })).toMatchObject(failure("FROM WorkItems"));
  world.instead["/wiql"] = () =>
    refuse(400, "TF51005: The query references a field that does not exist.");
  expect(await run(FIND, { wiql })).toMatchObject(
    failure("TF51005", { status: 400 }),
  );
});

test("a work item has its texts, its links and its newest comments", async () => {
  const link = (rel: string, url: string, name?: string) => ({
    rel,
    url,
    attributes: name === undefined ? { isLocked: false } : { name },
  });
  const items = `${BASE}/_apis/wit/workItems`;
  const long = "a".repeat(30_000);
  const comments = Array.from({ length: 45 }, (_, i) => `<div>${i + 1}</div>`);
  world.items = [
    {
      ...item(7, "Pay fails", {
        "System.WorkItemType": "Bug",
        "System.CreatedBy": person("Ada"),
        "System.CommentCount": 45,
        "WEF_6CB5_Kanban.Column": "Doing",
        "Microsoft.VSTS.TCM.ReproSteps": `${long}b`,
        "Microsoft.VSTS.Common.Priority": 2,
        "Custom.IsUrgent": true,
      }),
      relations: [
        link("System.LinkTypes.Hierarchy-Reverse", `${items}/3`),
        link("Microsoft.VSTS.Common.TestedBy-Forward", `${items}/4`),
        link(
          "System.LinkTypes.Remote.Related",
          `https://a.io/_apis/wit/workItems/3`,
        ),
        link(
          "ArtifactLink",
          "vstfs:///Git/PullRequestId/a%2Fb%2F12",
          "Pull Request",
        ),
      ],
      comments,
    },
  ];
  const whole = await run(READ, { id: 7 });
  expect(whole).toMatchObject({
    id: 7,
    type: "Bug",
    description: "",
    truncated: true,
    links: [
      {
        relation: "System.LinkTypes.Hierarchy-Reverse",
        id: 3,
        name: null,
        url: `${items}/3`,
      },
      { relation: "Microsoft.VSTS.Common.TestedBy-Forward", id: 4 },
      { id: null, url: "https://a.io/_apis/wit/workItems/3" },
      {
        relation: "ArtifactLink",
        id: null,
        name: "Pull Request",
        url: "vstfs:///Git/PullRequestId/a%2Fb%2F12",
      },
    ],
    comments: {
      length: 20,
      0: { author: "Bob", created: at(5), text: "<div>45</div>" },
    },
    next: "26",
  });
  expect(whole).toHaveProperty("fields", {
    "System.AreaPath": PROJECT,
    "System.CreatedBy": "Ada",
    "System.CommentCount": 45,
    "Microsoft.VSTS.TCM.ReproSteps": long,
    "Microsoft.VSTS.Common.Priority": 2,
    "Custom.IsUrgent": true,
  });
  world.items = [item(9, "Short", { "System.Description": "<p>It fails</p>" })];
  expect(await run(READ, { id: 9 })).toMatchObject({
    description: "<p>It fails</p>",
    fields: { "System.AreaPath": PROJECT },
    truncated: false,
    links: [],
    comments: [],
    next: null,
  });
  // In between, somebody deleted number 40, and wrote a new one.
  const later = [...comments.with(39, ""), "<div>46</div>"];
  world.items = [{ ...item(7, "Pay fails"), comments: later }];
  expect(await run(READ, { id: 7, next: "26" })).toMatchObject({
    comments: { length: 20, 0: { text: "<div>25</div>" } },
    next: "6",
  });
  expect(await run(READ, { id: 7, next: "6" })).toMatchObject({
    comments: { length: 5, 0: { text: "<div>5</div>" } },
    next: null,
  });
  expect(await run(READ, { id: 8 })).toMatchObject(
    failure("TF401232", { status: 404 }),
  );
});

test("a wrong or old token is an error of the sign-in, and never an empty list", async () => {
  const of = { branch: "main" };
  const wrong = { AZURE_DEVOPS_TOKEN: "token-that-is-too-old" };
  expect(await run(FAILURE, { project: PROJECT, of }, wrong)).toMatchObject(
    failure("The sign-in did not work", { status: 203 }),
  );
  const wiql = "SELECT [System.Id] FROM WorkItems";
  expect(await run(FIND, { wiql }, wrong)).toMatchObject(
    failure("The sign-in did not work", { status: 203 }),
  );
  world.instead["/_apis"] = () => signIn(302);
  expect(await why(of)).toMatchObject(
    failure("The sign-in did not work", { status: 302 }),
  );
  // A server can repeat what it got.
  world.instead["/_apis"] = () =>
    refuse(401, `TF400813: Basic ${BASIC}, ${TOKEN} is not authorized`);
  expect(await why(of)).toMatchObject(
    failure("TF400813: Basic <redacted>, <redacted> is not", { status: 401 }),
  );
  // A short one is in many words, so `run` cannot look for it.
  const { output } = await runAbility(
    FAILURE,
    { project: PROJECT, of },
    {
      folder: home,
      env: { AZURE_DEVOPS_URL: BASE, AZURE_DEVOPS_TOKEN: "a" },
    },
  );
  expect(output).toMatchObject(failure("is not authorized", { status: 401 }));
  // Only the log has a sign-in, because the token ended a moment before.
  world.instead = { "/logs/7": () => signIn(203) };
  expect(await why({ run: 12 }, { logs: true })).toMatchObject({
    failedSteps: [
      { problem: expect.stringContaining("The sign-in did not work") },
    ],
  });
});

test("a server that says nothing ends in time", async () => {
  world.instead["/timeline"] = () => new Promise<Response>(() => {});
  expect(
    await run(FAILURE, { project: PROJECT, of: { run: 12 } }, {}, 200),
  ).toMatchObject(failure("No answer in 30 seconds"));
  // Each answer is in time, but not all of them together.
  world.runs = Array.from({ length: 60 }, (_, i) => ({
    ...FAILED,
    id: i + 1,
    pipeline: "x".repeat(i + 1),
  }));
  world.instead["/timeline"] = async () => {
    await Bun.sleep(100);
    return new Response(null, { status: 204 });
  };
  expect(
    await run(FAILURE, { project: PROJECT, of: { branch: "main" } }, {}, 100),
  ).toMatchObject(failure("No answer in 120 seconds"));
});

test.each([
  "",
  "https://dev.azure.com",
  "https://dev.azure.com/example/Shop",
  "http://dev.azure.com/example",
  "https://example@dev.azure.com/example",
  "dev.azure.com/example",
])("%j is no address of an organization", async (address) => {
  const input = { project: PROJECT, of: { run: 12 } };
  expect(
    await run(FAILURE, input, { AZURE_DEVOPS_URL: address }),
  ).toMatchObject(failure("Set AZURE_DEVOPS_URL"));
});

test("as a program, it ends", async () => {
  const { output } = await runAbility(
    FAILURE,
    { project: PROJECT, of: { run: 12 }, logs: true },
    {
      folder: home,
      env: { AZURE_DEVOPS_URL: BASE, AZURE_DEVOPS_TOKEN: TOKEN },
    },
    asProgram,
  );
  expect(output).toMatchObject({ failedSteps: [{ result: "failed" }] });
});

/** The cloud, but no request leaves this computer. The first program `az` is an imitation. */
const inCloud = async (az: string, env: Readonly<Record<string, string>>) => {
  const sent: Array<string> = [];
  const fetch = (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const address = url instanceof Request ? url.url : url.toString();
    sent.push(`${address} ${headers.get("authorization") ?? ""}`);
    return Promise.resolve(listOf([]));
  };
  writeFileSync(join(home, "az"), `#!/bin/sh\n${az}\n`, { mode: 0o700 });
  const before = process.env["PATH"];
  process.env["PATH"] = `${home}:${before ?? ""}`;
  const result = await Effect.gen(function* () {
    const read = yield* ReadAzureDevopsPipelineFailure;
    return yield* read({ project: "Shop", of: { branch: "main" } });
  }).pipe(
    Effect.provide(
      ReadAzureDevopsPipelineFailureImplementation.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            BunServices.layer,
            RunLog.layerNoop,
            // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
            FetchHttpClient.layer,
            Layer.succeed(
              // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
              FetchHttpClient.Fetch,
              Object.assign(fetch, { preconnect: () => {} }),
            ),
            ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
          ),
        ),
      ),
    ),
    Effect.match({
      onFailure: (failed) => failed,
      onSuccess: (output) => output,
    }),
    Effect.ensuring(
      Effect.sync(() => {
        process.env["PATH"] = before;
      }),
    ),
    Effect.runPromise,
  );
  return { result, sent };
};

test("without a token, the cloud gets that of az, and no other server does", async () => {
  const service = "499b84ac-1321-427f-aa17-267ca6975798";
  const az = `[ "$*" = "account get-access-token --resource=${service} --query=accessToken --output=tsv" ] && echo token-of-az-for-nobody`;
  const cloud = { AZURE_DEVOPS_URL: "https://dev.azure.com/example" };
  const { result, sent } = await inCloud(az, cloud);
  expect(result).toMatchObject({ runs: [], more: false });
  expect(sent).toEqual([
    expect.stringMatching(
      /^https:\/\/dev\.azure\.com\/example\/Shop\/_apis\/build\/builds\?.* Bearer token-of-az-for-nobody$/u,
    ),
  ]);
  const own = await inCloud(az, { ...cloud, AZURE_DEVOPS_TOKEN: TOKEN });
  expect(own.sent).toEqual([expect.stringMatching(`Basic ${BASIC}$`)]);
  const server = { AZURE_DEVOPS_URL: "https://dev.azure.com.example.com/a" };
  expect(await inCloud(az, server)).toMatchObject({
    result: { _tag: "SecretMissing" },
    sent: [],
  });
  const refused = "echo 'Please run: az login' >&2; exit 1";
  expect(await inCloud(refused, cloud)).toMatchObject({
    result: {
      _tag: "RequestFailed",
      reason: expect.stringMatching(
        "Set AZURE_DEVOPS_TOKEN, or sign in with `az login`: Please run: az login",
      ),
    },
    sent: [],
  });
  // With `--debug` in its settings, `az` can say much, and also a token.
  const token = `eyJ${"hbGciOi1"}.eyJ${"yb2xlIjo1"}.of-nobody`;
  const loud = `echo '${"x".repeat(1991)} ${token}' >&2; exit 1`;
  const { result: said } = await inCloud(loud, cloud);
  expect(said).toMatchObject({
    reason: expect.stringMatching(/`az login`: x{1991} <token>$/u),
  });
});
