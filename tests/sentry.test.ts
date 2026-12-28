import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const TOKEN = "sentry-token-of-nobody";
const PATH = "/sentry/api/0/organizations/acme/issues/";
/** As in https://docs.sentry.io/api/events/retrieve-an-issue. */
const ISSUE = {
  id: "1341191803",
  shortId: "PUMP-STATION-1",
  project: { id: "5236886", slug: "pump-station" },
  title: "SyntaxError: Unexpected token: punc (})",
  culprit: "charge in checkout",
  permalink: "https://acme.sentry.io/issues/1341191803/",
  metadata: { value: "Not the title" },
  status: "unresolved",
  statusDetails: {},
  substatus: "regressed",
  assignedTo: null,
  count: "150",
  userCount: 12,
  firstSeen: "2020-06-01T00:00:00Z",
  lastSeen: "2020-06-17T22:26:56Z",
};
const RESOLVED = { ...ISSUE, status: "resolved", substatus: null };
const frame = (filename: string, more: object = {}) => ({
  filename,
  function: "run",
  lineNo: 7,
  colNo: null,
  inApp: false,
  vars: { value: "PRIVATE_VAR" },
  context: [[7, "PRIVATE_SOURCE"]],
  ...more,
});
/** As in https://docs.sentry.io/api/events/retrieve-an-issue-event. */
const EVENT = {
  groupID: ISSUE.id,
  eventID: "9999aaaaca8b46d797c23c6077c6ff01",
  dateCreated: "2020-06-17T22:26:56.098086Z",
  title: ISSUE.title,
  message: "",
  contexts: { private: "PRIVATE_CONTEXT" },
  user: { ip_address: "192.0.2.8", email: "PRIVATE_MAIL" },
  tags: [
    { key: "release", value: "Shop.Api@1.4.0.12" },
    { key: "environment", value: "production" },
    { key: "url", value: "PRIVATE_TAG" },
  ],
  errors: [
    {
      type: "js_no_source",
      message: "Source code was not found",
      data: { url: "PRIVATE_DATA" },
    },
    { type: "js_no_source", message: "Source code was not found" },
  ],
  occurrence: null,
  entries: [
    {
      type: "exception",
      data: {
        values: [
          { type: "Error", value: "connect ECONNREFUSED 10.0.0.5:5432" },
          {
            type: "PumpError",
            value: `No pump ${TOKEN}`,
            stacktrace: {
              framesOmitted: [5, 9],
              frames: [
                frame("src/old.ts?PRIVATE_URL", { inApp: true }),
                frame("src/pump.ts", { inApp: true, lineNo: 11, colNo: 3 }),
                ...Array.from({ length: 30 }, (_, i) => frame(`lib-${i}.js`)),
              ],
            },
          },
        ],
      },
    },
    { type: "threads", data: { values: [{ crashed: true }, {}] } },
    {
      type: "breadcrumbs",
      data: {
        values: Array.from({ length: 12 }, (_, i) => ({
          timestamp: "2020-06-17T22:26:55Z",
          category: "xhr",
          // The cut at 1000 characters would leave a part of the token.
          message:
            i === 11
              ? `${"x".repeat(965)}${TOKEN} end`
              : `GET ${i}?code=n0body`,
          data: { url: "PRIVATE_CRUMB" },
        })),
      },
    },
    {
      type: "request",
      data: { headers: [["Cookie", "PRIVATE_COOKIE"]], data: "PRIVATE_BODY" },
    },
    { type: "csp", data: "PRIVATE_REPORT" },
  ],
};

interface World {
  issue: object;
  event: object | null;
  asked: Array<URL>;
  sent: Array<unknown>;
  headers: Record<string, string>;
  answer?: (request: Request) => Response;
}
const start = (): World => ({
  issue: ISSUE,
  event: EVENT,
  asked: [],
  sent: [],
  headers: {},
});
let world = start();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const url = new URL(request.url);
    world.asked.push(url);
    if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) {
      return Response.json({ detail: "Invalid token" }, { status: 401 });
    }
    if (request.method === "PUT") {
      world.sent.push(await request.json());
      return world.answer?.(request) ?? Response.json(world.issue);
    }
    if (url.pathname === PATH) {
      // Without -1, it gives only the projects of the teams of the user, and here he has none.
      const issues =
        url.searchParams.get("project") === "-1" ? [world.issue] : [];
      return Response.json(issues, { headers: world.headers });
    }
    if (url.pathname.endsWith("/events/latest/")) {
      return world.event === null
        ? Response.json({ detail: "No matching event" }, { status: 404 })
        : Response.json(world.event);
    }
    return Response.json(world.issue);
  },
});

const home = mkdtempSync(join(tmpdir(), "suco-sentry-"));
beforeAll(() => {
  addFor(home, "sentry");
});
beforeEach(() => {
  world = start();
});
afterAll(async () => {
  await server.stop(true);
  rmSync(home, { recursive: true, force: true });
});

const run = async (name: string, input: object) => {
  const child = Bun.spawn(
    [
      process.execPath,
      MAIN,
      "run",
      name,
      "--input",
      JSON.stringify({ organization: "acme", ...input }),
    ],
    {
      cwd: home,
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        SUCO_DATA: "memory",
        SENTRY_URL: `${server.url.origin}/sentry/`,
        SENTRY_TOKEN: TOKEN,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(stdout + stderr).not.toContain(TOKEN);
  const output: unknown = JSON.parse(exitCode === 0 ? stdout : stderr);
  return output;
};
const find = (input: object = {}) => run("find-sentry-issues", input);
const read = (input: object = {}) =>
  run("read-sentry-issue", { issue: ISSUE.id, ...input });
const update = (change: object, issue = ISSUE.id) =>
  run("update-sentry-issue", { issue, change });
const failure = (tag: string, reason: string) => ({
  error: { _tag: tag, reason: expect.stringContaining(reason) },
});
const linkOf = (results: boolean) =>
  `<https://example.invalid/?&cursor=0:0:1>; rel="previous"; results="${!results}"; cursor="0:0:1", <https://example.invalid/?&cursor=0:20:0>; rel="next"; results="${results}"; cursor="0:20:0"`;

test("a search gives the issues, and only Sentry says if there are more", async () => {
  world.headers = { Link: linkOf(true) };
  expect(await find()).toEqual({
    issues: [
      {
        id: ISSUE.id,
        shortId: ISSUE.shortId,
        project: "pump-station",
        title: ISSUE.title,
        culprit: ISSUE.culprit,
        url: ISSUE.permalink,
        status: "unresolved",
        substatus: "regressed",
        details: null,
        assignedTo: null,
        count: 150,
        userCount: 12,
        firstSeen: ISSUE.firstSeen,
        lastSeen: ISSUE.lastSeen,
      },
    ],
    more: true,
  });
  world.headers = { Link: linkOf(false) };
  const query = 'age:-24h release:"pump@1.0"';
  const input = { query, environment: "production", sort: "freq", limit: 5 };
  expect(await find({ ...input, period: "7d" })).toMatchObject({ more: false });
  // For an event ID, Sentry gives no `Link`.
  world.headers = {};
  expect(await find({ query: "" })).toMatchObject({ more: false });
  expect(
    world.asked.map(({ searchParams }) => {
      const { project, ...others } = Object.fromEntries(searchParams);
      expect(project).toBe("-1");
      return others;
    }),
  ).toEqual([
    { query: "is:unresolved", limit: "20", statsPeriod: "24h" },
    {
      query,
      environment: "production",
      sort: "freq",
      limit: "5",
      statsPeriod: "7d",
    },
    { query: "", limit: "20", statsPeriod: "24h" },
  ]);
}, 60_000);

test("Sentry pagination uses only the next cursor regardless of parameter order", async () => {
  world.headers = {
    Link: '<https://example.invalid/other>; cursor="0:20:0"; results="true"; rel="next"',
  };
  expect(await find({ pages: 2 })).toMatchObject({ more: true });
  expect(world.asked[1]?.searchParams.get("cursor")).toBe("0:20:0");
  expect(world.asked[1]?.pathname).toBe(world.asked[0]?.pathname);
});

test("Sentry rejects incomplete continuation metadata even on the last requested page", async () => {
  for (const parameters of [
    'results="true"',
    'cursor="x"',
    'results="maybe"; cursor="x"',
  ]) {
    world.headers = {
      Link: `<https://example.invalid/>; rel="next"; ${parameters}`,
    };
    expect(await find()).toMatchObject(failure("RequestFailed", "pagination"));
  }
});

test("an event has the own code first, and names what is not here", async () => {
  const result = await read({ environment: "production" });
  expect(world.asked[1]?.search).toBe("?environment=production");
  expect(result).toMatchObject({
    issue: { title: ISSUE.title },
    event: {
      id: EVENT.eventID,
      at: EVENT.dateCreated,
      message: null,
      stacks: [
        {
          error: "PumpError: No pump <redacted>",
          frames: [
            "src/pump.ts:11:3 run",
            "src/old.ts:7 run",
            "lib-29.js:7 run (library)",
            ...Array.from({ length: 7 }, (): unknown => expect.any(String)),
          ],
          moreFrames: 26,
        },
        {
          error: "Error: connect ECONNREFUSED 10.0.0.5:5432",
          frames: [],
          moreFrames: 0,
        },
      ],
      problems: ["Source code was not found"],
      breadcrumbs: {
        length: 10,
        0: "2020-06-17T22:26:55Z xhr GET 2?code=<hidden>",
      },
      tags: ["release: Shop.Api@1.4.0.12", "environment: production"],
      notShown: [
        "2 threads",
        "2 older breadcrumbs",
        "request",
        "csp",
        "tag url",
      ],
    },
  });
  const text = JSON.stringify(result);
  expect(text).not.toMatch(/PRIVATE_|192\.0\.2\.8/u);
  expect(text).toContain(`${"x".repeat(965)}<redacted>…`);
}, 60_000);

test("other events: a message, a crash in a thread, and what Sentry found itself", async () => {
  const frames = [
    frame("app.js", { inApp: true, lineNo: 1, colNo: 480_441, function: null }),
  ];
  world.event = {
    eventID: "1",
    tags: null,
    occurrence: { evidenceDisplay: [{ name: "Query", value: "PRIVATE_SQL" }] },
    entries: [
      { type: "message", data: { message: "No %s", formatted: "No pump" } },
      {
        type: "threads",
        data: {
          values: [
            { stacktrace: { frames: [frame("idle.js")] } },
            { crashed: true, stacktrace: { frames } },
          ],
        },
      },
      // One in another form is not only empty.
      { type: "breadcrumbs", data: { values: "PRIVATE_FORM" } },
    ],
  };
  const result = await read();
  expect(result).toMatchObject({
    event: {
      at: null,
      message: "No pump",
      stacks: [{ error: "Thread", frames: ["app.js:1:480441"] }],
      problems: ["The code is minified, without a source map"],
      breadcrumbs: [],
      tags: [],
      notShown: ["1 threads", "breadcrumbs", "occurrence"],
    },
  });
  expect(JSON.stringify(result)).not.toContain("PRIVATE_");

  world.event = null;
  expect(await read()).toMatchObject({ issue: { id: ISSUE.id }, event: null });
}, 60_000);

test("a native crash without symbols gives the library and the address", async () => {
  const native = {
    package: "/Users/PRIVATE_NAME/lib/libpump.so",
    instructionAddr: "0x7f3a10",
  };
  const stacktrace = {
    frames: [native, { ...native, symbol: "_ZN4pump3runEv" }],
  };
  const values = [{ type: "SIGSEGV", stacktrace }];
  world.event = {
    eventID: "1",
    entries: [{ type: "exception", data: { values } }],
  };
  const result = await read();
  expect(result).toMatchObject({
    event: {
      stacks: [
        { frames: ["libpump.so _ZN4pump3runEv", "libpump.so 0x7f3a10"] },
      ],
    },
  });
  expect(JSON.stringify(result)).not.toContain("PRIVATE_");
}, 60_000);

test("without an error, the stack is beside the message or in a thread that has one", async () => {
  const stacktrace = { frames: [frame("pump.ts")] };
  const frames = ["pump.ts:7 run (library)"];
  const threads = { type: "threads", data: { values: [{}, { stacktrace }] } };
  world.event = { eventID: "1", entries: [threads] };
  expect(await read()).toMatchObject({
    event: { stacks: [{ error: "Thread", frames }], notShown: ["1 threads"] },
  });
  const beside = { type: "stacktrace", data: stacktrace };
  world.event = { eventID: "1", entries: [beside, threads] };
  expect(await read()).toMatchObject({
    event: { stacks: [{ error: "Stack", frames }], notShown: ["2 threads"] },
  });
}, 60_000);

test("a very large event gives a short answer, which says how many more there are", async () => {
  const long = "x".repeat(5000);
  const many = <A>(make: (i: number) => A) =>
    Array.from({ length: 200 }, (_, i) => make(i));
  world.issue = {
    ...ISSUE,
    title: long,
    culprit: `${"x".repeat(995)}${TOKEN}`,
  };
  world.event = {
    eventID: "1",
    tags: many((i) => ({ key: `${i}${long}`, value: "" })),
    errors: many((i) => ({ type: "js_error", message: `${i}${long}` })),
    entries: [
      { type: "exception", data: { values: many((i) => ({ type: `E${i}` })) } },
    ],
  };
  const result = await read();
  expect(result).toMatchObject({
    issue: {
      title: `${"x".repeat(1000)}…`,
      culprit: `${"x".repeat(995)}<reda…`,
    },
    event: {
      stacks: { length: 10, 0: { error: "E199:" } },
      problems: { length: 11, 10: "190 more" },
      notShown: { length: 11, 0: "190 more stacks", 10: "191 more" },
    },
  });
  expect(JSON.stringify(result).length).toBeLessThan(30_000);
}, 60_000);

test("an older Sentry can leave out fields, and an error names a wrong one", async () => {
  const { id, project, status } = ISSUE;
  world.issue = { id, project, status, count: 3 };
  expect(await find()).toMatchObject({
    issues: [{ id, shortId: null, title: null, count: 3, assignedTo: null }],
  });
  world.issue = { ...ISSUE, culprit: { value: "PRIVATE_FORM" } };
  const wrong = await read();
  expect(wrong).toMatchObject(failure("RequestFailed", '["culprit"]'));
  expect(JSON.stringify(wrong)).not.toContain("PRIVATE_");
  // This is not the same as no event.
  world = { ...start(), event: { eventID: null, entries: [] } };
  expect(await read()).toMatchObject(failure("RequestFailed", '["eventID"]'));
}, 60_000);

test("a change gives the state before and after, and says if it did nothing", async () => {
  // With versions such as 1.4.0, Sentry gives the newest release and not `inNextRelease`.
  const next = { ...RESOLVED, statusDetails: { inRelease: "pump@1.4.0" } };
  world.answer = () => Response.json((world.issue = next));
  const change = { status: "resolvedInNextRelease" };
  const after = { status: "resolved", details: "pump@1.4.0" };
  expect(await update(change, "pump-station-1")).toMatchObject({
    changed: true,
    before: { status: "unresolved", details: null },
    after,
  });
  expect(await update(change)).toMatchObject({ changed: false, after });
  world.issue = ISSUE;

  const ignoreUntil = "2026-12-27T10:00:00Z";
  const ignored = { status: "ignored", ignoreDuration: 60 };
  const mail = { type: "team", id: "23", name: "Pumps", email: "PRIVATE_MAIL" };
  for (const [body, answer, details] of [
    [
      { status: "resolved" },
      { ...RESOLVED, statusDetails: { inNextRelease: true } },
      { details: "next release" },
    ],
    [
      ignored,
      { ...ISSUE, status: "ignored", statusDetails: { ignoreUntil } },
      { details: ignoreUntil },
    ],
    [
      { assignedTo: "team:23" },
      { ...ISSUE, assignedTo: mail },
      { assignedTo: "team:23 Pumps" },
    ],
  ] as const) {
    world.answer = () => Response.json(answer);
    const result = await update(body);
    expect(result).toMatchObject({ changed: true, after: details });
    expect(JSON.stringify(result)).not.toContain("PRIVATE_");
    expect(world.sent.at(-1)).toEqual(body);
  }
  // Without a time, it would be for ever.
  expect(await update({ status: "ignored" })).toMatchObject({
    _tag: "InvalidAbilityInput",
  });
  expect(world.sent).toHaveLength(5);
}, 60_000);

test("an issue that is a part of another one now does not change", async () => {
  world.issue = { ...ISSUE, id: "7", shortId: "PUMP-STATION-7" };
  expect(await update({ status: "resolved" })).toMatchObject(
    failure("RequestFailed", "is a part of PUMP-STATION-7 now"),
  );
  expect(world.sent).toEqual([]);
}, 60_000);

test("a change without a clear answer is uncertain, and goes out one time", async () => {
  /** It begins, and never ends. */
  const lost = (request: Request) => {
    server.timeout(request, 1);
    return new Response(
      new ReadableStream({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode("{"));
        },
      }),
    );
  };
  for (const answer of [
    () => Response.json({ detail: `Failed ${TOKEN}` }, { status: 502 }),
    () => new Response("<html>"),
    lost,
  ]) {
    world.sent = [];
    world.answer = answer;
    expect(await update({ status: "resolved" })).toMatchObject(
      failure("RequestUncertain", "look there before you try again"),
    );
    expect(world.sent).toHaveLength(1);
  }
  world.answer = () =>
    Response.json({ assignedTo: ["Unknown actor"] }, { status: 400 });
  expect(await update({ assignedTo: "nobody" })).toMatchObject(
    failure("RequestFailed", "Unknown actor"),
  );
}, 60_000);
