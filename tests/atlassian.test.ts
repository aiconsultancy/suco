import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigProvider, Effect, Fiber, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { RunLog } from "suco/runs";
import { FindJiraIssues } from "../abilities/atlassian/find-jira-issues/contract.ts";
import { FindJiraIssuesImplementation } from "../abilities/atlassian/find-jira-issues/run.ts";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const EMAIL = "dev@example.com";
const TOKEN = "ATATT3xFfGF0-made-up";
const BASIC = Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64");

interface Issue {
  key: string;
  summary: string;
  status: string;
  description?: string;
}
interface Comment {
  body: string;
}
/** The steps of a workflow. Two of them go to the same status. */
const STEPS = [
  { id: "21", name: "Start work", to: { name: "In Progress" } },
  { id: "31", name: "Fixed", to: { name: "Done" } },
  { id: "41", name: "Will not do", to: { name: "Done" } },
  { id: "51", name: "Ask", to: { name: "In Review" } },
];
const world: {
  issues: Array<Issue>;
  comments: Array<Comment>;
  sent: Array<unknown>;
  asked: Array<string>;
  /** What the next request to this path gets, such as `POST /comment`. */
  answers: Record<string, () => Response>;
} = { issues: [], comments: [], sent: [], asked: [], answers: {} };
beforeEach(() => {
  world.issues = [
    { key: "ENG-1", summary: "Fix the backup", status: "To Do" },
    { key: "ENG-2", summary: "Rotate keys", status: "In Progress" },
    { key: "ENG-3", summary: "Old work", status: "Done" },
  ];
  world.comments = [];
  world.sent = [];
  world.asked = [];
  world.answers = {};
});

const refuse = (status: number, message: string, errors = {}) =>
  Response.json(
    { errorMessages: message ? [message] : [], errors },
    { status },
  );
const HIDDEN = "Issue does not exist or you do not have permission to see it.";
const fieldsOf = ({ summary, status, description = "" }: Issue) => ({
  summary,
  status: { name: status },
  assignee: status === "To Do" ? null : { displayName: "Alice" },
  description: description || null,
  issuelinks: [
    {
      type: { name: "Blocks", inward: "is blocked by", outward: "blocks" },
      inwardIssue: { key: "ENG-9", fields: { summary: "A server" } },
    },
  ],
});
const Sent = Schema.Struct({
  fields: Schema.optionalKey(Schema.Struct({ summary: Schema.String })),
  transition: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
  body: Schema.optionalKey(Schema.String),
});

const STORED = `${'<h2>Plan</h2><ac:structured-macro ac:name="toc" />'.padEnd(29_999, "a")}😀 the end`;
const confluence = (
  path: string,
  params: URLSearchParams,
  isKnown: boolean,
) => {
  if (path === "/wiki/rest/api/user/current") {
    return Response.json(
      isKnown
        ? { type: "known", accountId: "u1" }
        : { type: "anonymous", accountId: "" },
    );
  }
  if (path === "/wiki/rest/api/search") {
    world.asked.push(params.get("cql") ?? "");
    const all = [
      {
        content: { id: "33", type: "page", title: "Backup" },
        entityType: "content",
        title: "Backup",
        excerpt: params.get("excerpt") ?? "",
        url: "/spaces/OPS/pages/33/Backup",
      },
      { entityType: "space", title: "Ops", excerpt: "", url: "/spaces/OPS" },
    ];
    // It gives at most two, and says where the next ones are.
    return Response.json({
      results: all.slice(0, Number(params.get("limit"))),
      _links: params.get("cql")?.includes("many")
        ? { next: "/rest/api/search?cursor=x" }
        : {},
    });
  }
  return path === "/wiki/api/v2/pages/33" &&
    params.get("body-format") === "storage"
    ? Response.json({
        id: "33",
        title: "Backup",
        status: "current",
        version: { number: 7 },
        body: { storage: { representation: "storage", value: STORED } },
        _links: { webui: "/spaces/OPS/pages/33/Backup" },
      })
    : Response.json(
        {
          errors: [
            { status: 404, code: "NOT_FOUND", title: "Cannot find a page" },
          ],
        },
        { status: 404 },
      );
};

/** All that a server can know of who asks. */
const sentBy = (request: Request) => {
  const header = request.headers.get("authorization")?.slice(6) ?? "";
  const [email = "", token = ""] = atob(header).split(":");
  return [header, email, btoa(token).replace(/=+$/u, "")].join(" ");
};

/** A Jira Cloud with the forms of its API version 2. */
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const { pathname, searchParams } = new URL(request.url);
    const isKnown = request.headers.get("authorization") === `Basic ${BASIC}`;
    if (pathname === "/rest/api/2/myself") {
      return isKnown
        ? Response.json({ accountId: "u1", displayName: "Dev" })
        : new Response(
            `Client must be authenticated to access this resource. ${sentBy(request)}`,
            { status: 401 },
          );
    }
    if (pathname.startsWith("/wiki/")) {
      return confluence(pathname, searchParams, isKnown);
    }
    const [, key = "", part = ""] =
      /^\/rest\/api\/2\/issue\/([^/]+)(.*)$/u.exec(pathname) ?? [];
    const name = `${request.method} ${key ? part || "/" : pathname}`;
    world.asked.push(name);
    const answer = world.answers[name];
    if (answer) {
      return answer();
    }
    if (name === "GET /rest/api/2/search/jql") {
      const from = Number(searchParams.get("nextPageToken") ?? 0);
      // With a wrong token, this is an empty list and no error. A page can have less than somebody asked for.
      const all = isKnown ? world.issues : [];
      const isOpenOnly = searchParams.get("jql")?.includes("!= Done");
      const found = all.filter((one) => !isOpenOnly || one.status !== "Done");
      const to = from + Math.min(Number(searchParams.get("maxResults")), 60);
      const isLast = to >= found.length;
      return Response.json({
        issues: found
          .slice(from, to)
          .map((one) => ({ key: one.key, fields: fieldsOf(one) })),
        // It can also leave out that a page is not the last one.
        ...(isLast ? { isLast } : { nextPageToken: String(to) }),
      });
    }
    const sent =
      request.method === "POST"
        ? Schema.decodeUnknownSync(Schema.Json)(await request.json())
        : {};
    const { fields, transition, body } = Schema.decodeUnknownSync(Sent)(sent);
    if (request.method === "POST") {
      world.sent.push(sent);
    }
    if (name === "POST /rest/api/2/issue") {
      const made = {
        key: "ENG-4",
        summary: fields?.summary ?? "",
        status: "To Do",
      };
      world.issues.push(made);
      return Response.json({ id: "10004", key: made.key }, { status: 201 });
    }
    const issue = world.issues.find((one) => one.key === key);
    if (issue === undefined) {
      return refuse(404, HIDDEN);
    }
    if (name === "GET /") {
      return Response.json({ key, fields: fieldsOf(issue) });
    }
    if (name === "GET /transitions") {
      return Response.json({ transitions: STEPS });
    }
    if (name === "POST /transitions") {
      const step = STEPS.find(({ id }) => id === transition?.id);
      issue.status = step?.to.name ?? "";
      return new Response(null, { status: 204 });
    }
    if (name === "POST /comment") {
      world.comments.unshift({ body: body ?? "" });
      return Response.json({ id: "1", body }, { status: 201 });
    }
    const start = Number(searchParams.get("startAt"));
    const most = Number(searchParams.get("maxResults"));
    const isNewestFirst = searchParams.get("orderBy") === "-created";
    const all = isNewestFirst ? world.comments : world.comments.toReversed();
    return Response.json({
      total: all.length,
      comments: all.slice(start, start + most).map((one) => ({
        ...one,
        author: { displayName: "Bob" },
        created: "2026-11-29T19:29:55.626+0200",
      })),
    });
  },
});
const SITE = `http://127.0.0.1:${String(server.port)}`;

let home = "";
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-atlassian-"));
  addFor(home, "atlassian");
});
afterAll(async () => {
  rmSync(home, { recursive: true, force: true });
  await server.stop(true);
});

const run = async (ability: string, input: object, token = TOKEN) => {
  const child = Bun.spawn(
    [process.execPath, MAIN, "run", ability, "--input", JSON.stringify(input)],
    {
      cwd: home,
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        SUCO_DATA: "memory",
        ATLASSIAN_URL: `${SITE}/`,
        ATLASSIAN_EMAIL: EMAIL,
        ATLASSIAN_API_TOKEN: token,
      },
      stderr: "pipe",
    },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return Schema.decodeSync(Schema.fromJsonString(Schema.Json))(
    (await child.exited) === 0 ? stdout : stderr,
  );
};
const failure = (_tag: string, ...parts: ReadonlyArray<string>) => ({
  error: {
    _tag,
    reason: expect.stringMatching(new RegExp(parts.join(".*"), "su")),
  },
});
const FIND = "find-jira-issues";
const READ = "read-jira-issue";
const ENSURE = "ensure-jira-issue";
const UPDATE = "update-jira-issue";
const PAGES = "find-confluence-pages";
const PAGE = "read-confluence-page";

test("find gives the issues of all pages, and says if there are more", async () => {
  expect(await run(FIND, { jql: "project = ENG", limit: 2 })).toEqual({
    issues: [
      {
        key: "ENG-1",
        summary: "Fix the backup",
        status: "To Do",
        assignee: null,
        url: `${SITE}/browse/ENG-1`,
      },
      expect.objectContaining({ key: "ENG-2", assignee: "Alice" }),
    ],
    more: true,
  });
  world.issues = Array.from({ length: 80 }, (_, i) => ({
    key: `ENG-${String(i)}`,
    summary: "One",
    status: "To Do",
  }));
  const all = await run(FIND, { jql: "project = ENG", limit: 80 });
  expect(all).toMatchObject({ more: false });
  world.answers["GET /rest/api/2/search/jql"] = () =>
    Response.json({ issues: [] });
  expect(await run(FIND, { jql: "project = NONE" })).toEqual({
    issues: [],
    more: false,
  });
  expect(all).toHaveProperty("issues.length", 80);
  world.answers["GET /rest/api/2/search/jql"] = () =>
    refuse(400, "Error in JQL Query: Expecting a value.");
  expect(await run(FIND, { jql: "project =" })).toMatchObject(
    failure("RequestFailed", "HTTP 400", "Error in JQL Query"),
  );
});

test("a wrong token is an error, and not an empty list, and no form of it is in the error", async () => {
  const wrong = "ATATT3xFfGF0-too-old";
  for (const [ability, input] of [
    [FIND, { jql: "project = ENG" }],
    [ENSURE, { project: "ENG", summary: "New" }],
    [PAGES, { cql: "type = page" }],
  ] as const) {
    const answer = await run(ability, input, wrong);
    expect(answer).toMatchObject(
      failure(
        "RequestFailed",
        "The sign-in did not work: ",
        ability === PAGES ? "accountId" : "401: Client must be .* <redacted>",
      ),
    );
    for (const text of [wrong, btoa(wrong), btoa(`${EMAIL}:${wrong}`), EMAIL]) {
      expect(JSON.stringify(answer)).not.toContain(text.replace(/=+$/u, ""));
    }
  }
  expect(world.asked).toEqual([]);
});

test("read gives the texts as Jira has them, with its newest comments", async () => {
  // Jira writes a part that this format does not know as JSON.
  const description =
    'h2. Plan\n\n{code:java}x{code}\n{adf:display=block}\n{"type":"nestedExpand"}\n{adf}';
  world.issues = [
    { key: "ENG-1", summary: "One", status: "To Do", description },
  ];
  world.comments = Array.from({ length: 22 }, (_, i) => ({ body: `No. ${i}` }));
  world.comments[0] = { body: "a".repeat(5001) };
  const issue = await run(READ, { key: "ENG-1" });
  expect(issue).toMatchObject({
    key: "ENG-1",
    description,
    truncated: false,
    links: [{ relation: "is blocked by", key: "ENG-9", summary: "A server" }],
    moreComments: true,
  });
  expect(issue).toHaveProperty("comments.length", 20);
  expect(issue).toHaveProperty("comments.0.text", "a".repeat(5000));
  expect(issue).toHaveProperty("comments.0.truncated", true);
  expect(issue).toHaveProperty("comments.1", {
    author: "Bob",
    created: "2026-11-29T19:29:55.626+0200",
    text: "No. 1",
    truncated: false,
  });
  expect(await run(READ, { key: "ENG-1", skipComments: 20 })).toMatchObject({
    comments: [{ text: "No. 20" }, { text: "No. 21" }],
    moreComments: false,
  });
  // Jira can give less than somebody asked for.
  world.answers["GET /comment"] = () =>
    Response.json({ total: 30, comments: [{ created: "", body: "One" }] });
  for (const [skipComments, moreComments] of [
    [28, true],
    [29, false],
  ]) {
    expect(await run(READ, { key: "ENG-1", skipComments })).toMatchObject({
      moreComments,
    });
  }
  expect(await run(READ, { key: "ENG-99" })).toMatchObject(
    failure("RequestFailed", "HTTP 404", "do not have permission"),
  );
});

test("ensure finds an open issue with the summary, and makes no second one", async () => {
  expect(
    await run(ENSURE, { project: "ENG", summary: " fix the BACKUP" }),
  ).toEqual({ key: "ENG-1", url: `${SITE}/browse/ENG-1`, changed: false });
  expect(world.sent).toEqual([]);
  const input = {
    project: "ENG",
    summary: "Old work",
    issueType: "Bug",
    description: "See [the log|https://example.com]\n{code}x{code}",
    labels: ["ops"],
  };
  const made = { key: "ENG-4", url: `${SITE}/browse/ENG-4` };
  expect(await run(ENSURE, input)).toEqual({ ...made, changed: true });
  expect(await run(ENSURE, input)).toEqual({ ...made, changed: false });
  expect(world.sent).toEqual([
    {
      fields: {
        project: { key: "ENG" },
        summary: "Old work",
        issuetype: { name: "Bug" },
        description: input.description,
        labels: ["ops"],
      },
    },
  ]);
});

test("ensure creates nothing if it cannot know which issue it is", async () => {
  world.issues.push({ key: "ENG-7", summary: "Rotate Keys", status: "To Do" });
  const input = { project: "ENG", summary: "Rotate keys" };
  expect(await run(ENSURE, input)).toMatchObject(
    failure("JiraConflict", "More than one", "ENG-2, ENG-7"),
  );
  world.issues = Array.from({ length: 1001 }, (_, i) => ({
    key: `ENG-${String(i)}`,
    summary: "One",
    status: "To Do",
  }));
  expect(await run(ENSURE, input)).toMatchObject(
    failure("JiraConflict", "more than 1000 open issues"),
  );
  // There are more, but Jira does not say where, or gives the same page again.
  for (const page of [{}, { nextPageToken: null }, { nextPageToken: "x" }]) {
    world.answers["GET /rest/api/2/search/jql"] = () =>
      Response.json({ issues: [], isLast: false, ...page });
    expect(await run(ENSURE, input)).toMatchObject(
      failure("RequestFailed", "does not give them"),
    );
  }
  expect(world.sent).toEqual([]);
});

test("Markdown is refused, because Jira would show it as it is", async () => {
  for (const text of [
    "```sh\nls\n```",
    "See [this](https://example.com)",
    "{code}x{code}\n[this](https://example.com) {noformat}x{noformat}",
  ]) {
    expect(await run(UPDATE, { key: "ENG-1", comment: text })).toMatchObject({
      _tag: "InvalidAbilityInput",
      issue: expect.stringContaining("{code}"),
    });
  }
  expect(world.asked).toEqual([]);
  // In a block, it is an example.
  const comment =
    "{code:md}\n```\n[a](https://a.example)\n```\n{code}\n{noformat}[b](https://b.example){noformat}";
  expect(await run(UPDATE, { key: "ENG-1", comment })).toMatchObject({
    changed: true,
  });
});

test("update takes the step to a status by its name, and then adds the comment", async () => {
  const url = `${SITE}/browse/ENG-1`;
  expect(
    await run(UPDATE, { key: "ENG-1", status: "in progress", comment: "*Go*" }),
  ).toEqual({ url, status: "In Progress", changed: true });
  expect(world.sent).toEqual([{ transition: { id: "21" } }, { body: "*Go*" }]);
  // It is there already.
  expect(await run(UPDATE, { key: "ENG-1", status: "In Progress" })).toEqual({
    url,
    status: "In Progress",
    changed: false,
  });
  expect(await run(UPDATE, { key: "ENG-1", comment: "More" })).toEqual({
    url,
    status: "In Progress",
    changed: true,
  });
  expect(world.sent).toHaveLength(3);
});

test("update changes nothing if there is not one step to the status", async () => {
  for (const status of ["Closed", "Done"]) {
    expect(
      await run(UPDATE, { key: "ENG-1", status, comment: "x" }),
    ).toMatchObject(
      failure("JiraConflict", `To Do to ${status}`, String.raw`Done \(Fixed\)`),
    );
  }
  world.answers["POST /transitions"] = () =>
    refuse(400, "", { resolution: "Resolution is required." });
  const input = { key: "ENG-1", status: "In Review", comment: "x" };
  expect(await run(UPDATE, input)).toMatchObject(
    failure("RequestFailed", "HTTP 400", "Resolution is required"),
  );
  expect(world.sent).toEqual([]);
  world.answers = {};
  // The step itself has a name too.
  world.issues[0] = { key: "ENG-1", summary: "One", status: "To Do" };
  STEPS.push({ id: "61", name: "Done", to: { name: "Done" } });
  const done = { key: "ENG-1", status: "Done" };
  STEPS.push({ id: "62", name: "Done", to: { name: "Done" } });
  expect(await run(UPDATE, done)).toMatchObject(failure("JiraConflict"));
  STEPS.pop();
  expect(await run(UPDATE, done)).toMatchObject({ status: "Done" });
  STEPS.pop();
  expect(world.sent).toEqual([{ transition: { id: "61" } }]);
});

test("update also takes the name of a step, if no status has it", async () => {
  expect(await run(UPDATE, { key: "ENG-1", status: "fixed" })).toMatchObject({
    status: "Done",
    changed: true,
  });
  expect(world.sent).toEqual([{ transition: { id: "31" } }]);
});

test("after a comment, update says which status the issue has now", async () => {
  const input = { key: "ENG-1", comment: "It is back" };
  world.answers["POST /comment"] = () => {
    world.issues[0] = { key: "ENG-1", summary: "One", status: "Reopened" };
    return Response.json({ id: "1" }, { status: 201 });
  };
  expect(await run(UPDATE, input)).toMatchObject({ status: "Reopened" });
  world.answers["POST /comment"] = () => {
    world.answers["GET /"] = () => refuse(403, "No more.");
    return Response.json({ id: "1" }, { status: 201 });
  };
  expect(await run(UPDATE, input)).toMatchObject(
    failure("RequestUncertain", "The comment was added", "No more"),
  );
});

test("a lost answer to a change is uncertain, and the change goes out one time", async () => {
  const lost = () => new Response("Gateway Timeout", { status: 504 });
  const cases = [
    ["POST /rest/api/2/issue", ENSURE, { project: "ENG", summary: "New" }, ""],
    ["POST /comment", UPDATE, { key: "ENG-1", comment: "x" }, ""],
    ["POST /transitions", UPDATE, { key: "ENG-1", status: "In Review" }, ""],
    [
      "POST /comment",
      UPDATE,
      { key: "ENG-1", status: "In Review", comment: "x" },
      "The status was changed. Then the comment went wrong",
    ],
  ] as const;
  for (const [name, ability, input, reason] of cases) {
    world.asked = [];
    world.answers = { [name]: lost };
    expect(await run(ability, input)).toMatchObject(
      failure("RequestUncertain", reason, "HTTP 504", "It can have happened"),
    );
    expect(world.asked.filter((one) => one === name)).toHaveLength(1);
  }
});

test("after a change of the status, no error says that nothing happened", async () => {
  world.answers["POST /comment"] = () => refuse(403, "You cannot comment.");
  const input = { key: "ENG-1", status: "In Review", comment: "x" };
  expect(await run(UPDATE, input)).toMatchObject(
    failure("RequestUncertain", "The status was changed", "You cannot comment"),
  );
  expect(world.issues[0]).toMatchObject({ status: "In Review" });
});

test("Confluence gives what it finds, also if it is no page, and says if there is more", async () => {
  const page = {
    id: "33",
    type: "page",
    title: "Backup",
    excerpt: "indexed_unescaped",
    url: `${SITE}/wiki/spaces/OPS/pages/33/Backup`,
  };
  expect(await run(PAGES, { cql: "text ~ backup" })).toEqual({
    results: [
      page,
      {
        id: null,
        type: "space",
        title: "Ops",
        excerpt: "",
        url: `${SITE}/wiki/spaces/OPS`,
      },
    ],
    more: false,
  });
  expect(await run(PAGES, { cql: "text ~ backup", limit: 1 })).toEqual({
    results: [page],
    more: true,
  });
  expect(await run(PAGES, { cql: "text ~ many" })).toMatchObject({
    more: true,
  });
});

test("a page has its stored text with all its macros, in parts if it is long", async () => {
  // The limit is inside of the emoji.
  expect(STORED.slice(29_999, 30_001)).toBe("😀");
  const first = {
    title: "Backup",
    status: "current",
    version: 7,
    url: `${SITE}/wiki/spaces/OPS/pages/33/Backup`,
    text: STORED.slice(0, 29_999),
    next: 29_999,
  };
  expect(await run(PAGE, { id: "33" })).toEqual(first);
  expect(await run(PAGE, { id: "33", from: first.next })).toEqual({
    ...first,
    text: STORED.slice(29_999),
    next: null,
  });
  expect(await run(PAGE, { id: "34" })).toMatchObject(
    failure("RequestFailed", "HTTP 404", "Cannot find a page"),
  );
});

/** In this process, with a clock and a `fetch` of the test, so that no request goes out. */
const findWith = (
  answer: (url: string) => Promise<Response>,
  env: Readonly<Record<string, string>> = {},
) =>
  FindJiraIssues.pipe(
    Effect.flatMap((find) => find({ jql: "project = ENG" })),
    Effect.provide(
      FindJiraIssuesImplementation.layer.pipe(
        Layer.provide(RunLog.layerNoop),
        // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                ATLASSIAN_URL: "https://example.atlassian.net",
                ATLASSIAN_EMAIL: EMAIL,
                ATLASSIAN_API_TOKEN: TOKEN,
                ...env,
              },
            }),
          ),
        ),
      ),
    ),
    Effect.provideService(
      // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
      FetchHttpClient.Fetch,
      Object.assign(
        (url: string | URL | Request) =>
          answer(url instanceof Request ? url.url : url.toString()),
        { preconnect: () => {} },
      ),
    ),
  );

test("the token goes to no other computer without https", async () => {
  for (const address of [
    "http://example.atlassian.net",
    "http://127.0.0.1:80@example.com",
    "http://localhost.example.com",
  ]) {
    let asked = 0;
    const error = await Effect.runPromise(
      findWith(
        () => {
          asked += 1;
          return Promise.resolve(Response.json({}));
        },
        { ATLASSIAN_URL: address },
      ).pipe(Effect.flip),
    );
    expect(error).toMatchObject({
      _tag: "RequestFailed",
      reason: expect.stringContaining("Set ATLASSIAN_URL"),
    });
    expect(asked).toBe(0);
  }
});

test("with a cloud id, the token goes to the address for tokens with scopes", async () => {
  const asked: Array<string> = [];
  const found = await Effect.runPromise(
    findWith(
      (url) => {
        asked.push(url);
        return Promise.resolve(
          Response.json(
            url.endsWith("/myself")
              ? { accountId: "u1" }
              : {
                  isLast: true,
                  issues: [
                    {
                      key: "ENG-1",
                      fields: fieldsOf({
                        key: "",
                        summary: "One",
                        status: "Done",
                      }),
                    },
                  ],
                },
          ),
        );
      },
      { ATLASSIAN_CLOUD_ID: "c-1" },
    ),
  );
  expect(found.issues[0]?.url).toBe(
    "https://example.atlassian.net/browse/ENG-1",
  );
  const at = "https://api.atlassian.com/ex/jira/c-1/rest/api/2";
  expect(asked[0]).toBe(`${at}/myself`);
  expect(asked[1]).toStartWith(`${at}/search/jql?jql=project`);
});

test("a search that never ends stops after 60 seconds", () => {
  let asked = 0;
  const endless = findWith(async (url) => {
    asked += 1;
    await Bun.sleep(1);
    return Response.json(
      url.endsWith("/myself")
        ? { accountId: "u1" }
        : { issues: [], isLast: false, nextPageToken: `${asked}` },
    );
  });
  return Effect.gen(function* () {
    const fiber = yield* endless.pipe(Effect.flip, Effect.forkChild);
    // In steps, because each request also has its own limit.
    for (const more of [5, 10, 15]) {
      yield* Effect.promise(() => Bun.sleep(5)).pipe(
        Effect.repeat({ until: () => asked > more }),
      );
      yield* TestClock.adjust("20 seconds");
    }
    expect(yield* Fiber.join(fiber)).toMatchObject({
      _tag: "RequestFailed",
      reason: expect.stringContaining("60 seconds"),
    });
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
});
