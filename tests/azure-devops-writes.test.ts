import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const TOKEN = "token-of-nobody-0123456789";
const BASIC = btoa(`:${TOKEN}`);
const PROJECT = "Größe 1";
const ENSURE = "ensure-azure-devops-work-item";
const UPDATE = "update-azure-devops-work-item";
const STEPS = "Microsoft.VSTS.TCM.ReproSteps";
/** The states of each type, as in the process Agile, with one of its own. */
const TYPES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Task: {
    New: "Proposed",
    Active: "InProgress",
    "In Review": "InProgress",
    Closed: "Completed",
    Removed: "Removed",
  },
  Bug: { New: "Proposed", Resolved: "Resolved", Closed: "Completed" },
};
const PEOPLE: Readonly<Record<string, string>> = {
  "ada@example.com": "Ada",
  "bob@example.com": "Bob",
};

interface Item {
  readonly id: number;
  readonly rev: number;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly relations?: ReadonlyArray<unknown>;
}
const item = (id: number, title: string, fields = {}): Item => ({
  id,
  rev: 4,
  fields: {
    "System.TeamProject": PROJECT,
    "System.WorkItemType": "Task",
    "System.State": "New",
    "System.Title": title,
    ...fields,
  },
});
const Patch = Schema.Array(
  Schema.Struct({
    op: Schema.Literals(["add", "test"]),
    path: Schema.String,
    value: Schema.Json,
  }),
);
const world: {
  items: Array<Item>;
  /** What a query still sees, if it is behind. */
  queried: Array<Item> | undefined;
  /** Those that a query finds, but nobody can read. */
  hidden: Array<number>;
  queries: Array<string>;
  /** Each request that can change something. */
  sent: Array<{ path: string; patch: typeof Patch.Type }>;
  /** What such a request gets in place of the answer. */
  instead: (() => Response | Promise<Response>) | undefined;
  /** What another person does after Suco has read the item. */
  meanwhile: (() => void) | undefined;
} = {
  items: [],
  queried: undefined,
  hidden: [],
  queries: [],
  sent: [],
  instead: undefined,
  meanwhile: undefined,
};
beforeEach(() => {
  world.items = [item(1, "Pay by card"), item(2, "Pay by invoice")];
  world.queried = undefined;
  world.hidden = [];
  world.queries = [];
  world.sent = [];
  world.instead = undefined;
  world.meanwhile = undefined;
});

const refuse = (status: number, message: string) =>
  Response.json(
    { $id: "1", innerException: null, message, typeKey: "X", errorCode: 0 },
    { status },
  );
const signIn = () =>
  new Response("\r\n<!DOCTYPE html><html><title>Sign In</title></html>", {
    status: 203,
  });
const text = (value: unknown) => (typeof value === "string" ? value : "");
const personOf = (value: unknown) => {
  const known = Object.entries(PEOPLE).find((one) => one.includes(text(value)));
  return known && { displayName: known[1], uniqueName: known[0] };
};

/** Do all of a patch, or nothing. */
const apply = (old: Item, patch: typeof Patch.Type): Item | Response => {
  const relations = [...(old.relations ?? [])];
  const fields = { ...old.fields };
  for (const { op, path, value } of patch) {
    const name = path.replace("/fields/", "");
    if (op === "test") {
      if (path !== "/rev" || value !== old.rev) {
        return refuse(412, "VS403351: Test Operation for path /rev failed.");
      }
    } else if (path === "/relations/-") {
      relations.push(value);
    } else if (name === "System.AssignedTo") {
      fields[name] = personOf(value);
      if (fields[name] === undefined) {
        return refuse(400, `The identity value '${text(value)}' is unknown.`);
      }
    } else {
      fields[name] = value;
    }
  }
  const type = TYPES[text(fields["System.WorkItemType"])] ?? {};
  if (!(text(fields["System.State"]) in type)) {
    return refuse(400, "The field 'State' contains a value that is not there.");
  }
  if (fields["Custom.Needs"] === "Reason" && fields["System.State"] !== "New") {
    return refuse(400, "TF401320: Rule Error for field Reason. Required.");
  }
  // Without a change, there is no new revision.
  const isSame = JSON.stringify(fields) === JSON.stringify(old.fields);
  return { ...old, rev: old.rev + (isSame ? 0 : 1), fields, relations };
};
const save = (made: Item | Response) => {
  if (made instanceof Response) {
    return made;
  }
  const { "System.History": _, ...fields } = made.fields;
  world.items = [
    ...world.items.filter(({ id }) => id !== made.id),
    { ...made, fields },
  ];
  return Response.json(made);
};

const QUERY =
  /^SELECT \[System\.Id\] FROM WorkItems WHERE \[System\.TeamProject\] = @project AND \[System\.WorkItemType\] = "([^"]+)" AND \[System\.State\] IN \(([^)]+)\) AND \[System\.Title\] = (["'])((?:(?!\3).)+)\3$/u;
const query = (wiql: string, most: number) => {
  world.queries.push(wiql);
  const [, type = "", states = "", , title = ""] = QUERY.exec(wiql) ?? [];
  if (title === "") {
    return refuse(400, "TF51006: The query statement is missing a clause.");
  }
  const found = (world.queried ?? world.items).filter(
    ({ fields }) =>
      text(fields["System.WorkItemType"]).toLowerCase() ===
        type.toLowerCase() &&
      states.includes(`"${text(fields["System.State"])}"`) &&
      text(fields["System.Title"]).toLowerCase() === title.toLowerCase(),
  );
  return Response.json({
    asOf: "2026-12-27T10:00:00Z",
    workItems: found.slice(0, most).map(({ id }) => ({ id })),
  });
};

const Query = Schema.Struct({ query: Schema.String });
/** An organization, with the forms of the REST documentation of December 2026. */
const answer = async (request: Request) => {
  const url = new URL(request.url);
  const path = decodeURIComponent(url.pathname).replace("/example", "");
  if (request.headers.get("authorization") !== `Basic ${BASIC}`) {
    return signIn();
  }
  const [, type = "", states] =
    /\/workitemtypes\/([^/]+)(\/states)?$/u.exec(path) ?? [];
  const version = states ? "6.0-preview.1" : "6.0";
  if (url.searchParams.get("api-version") !== version) {
    return refuse(400, "The requested version is under preview, or not known");
  }
  if (path.startsWith("/_apis/wit/workitems") && request.method === "GET") {
    const wanted = Number(path.split("/").at(-1));
    const found = world.items.find(({ id }) => id === wanted);
    world.meanwhile?.();
    return found === undefined || world.hidden.includes(wanted)
      ? refuse(404, `TF401232: Work item ${wanted} does not exist.`)
      : Response.json(found);
  }
  const isPatch =
    request.headers.get("content-type") === "application/json-patch+json";
  if (isPatch) {
    const patch = Schema.decodeUnknownSync(Patch)(await request.json());
    world.sent.push({ path: `${request.method} ${path}`, patch });
    if (world.instead) {
      return world.instead();
    }
    const [, id] = /^\/_apis\/wit\/workitems\/(\d+)$/u.exec(path) ?? [];
    const old = world.items.find((one) => String(one.id) === id);
    if (request.method === "PATCH" && old) {
      return save(apply(old, patch));
    }
    const [, made] =
      new RegExp(`^/${PROJECT}/_apis/wit/workitems/\\$(.+)$`, "u").exec(path) ??
      [];
    const empty = item(9, "", { "System.WorkItemType": made });
    return request.method === "POST" && made
      ? save(apply({ ...empty, rev: 0 }, patch))
      : refuse(405, "The requested resource does not support this method.");
  }
  if (!path.startsWith(`/${PROJECT}/_apis/wit/`)) {
    return refuse(404, "VS800075: The project does not exist");
  }
  if (states) {
    const known = Object.keys(TYPES).find(
      (one) => one.toLowerCase() === type.toLowerCase(),
    );
    return known === undefined
      ? refuse(404, `VS402323: Work item type ${type} does not exist`)
      : Response.json({
          value: Object.entries(TYPES[known] ?? {}).map(([name, category]) => ({
            name,
            color: "b2b2b2",
            category,
          })),
        });
  }
  return path.endsWith("/wiql")
    ? query(
        Schema.decodeUnknownSync(Query)(await request.json()).query,
        Number(url.searchParams.get("$top")),
      )
    : refuse(404, "Not found");
};
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
const BASE = `http://127.0.0.1:${String(server.port)}/example`;

const home = mkdtempSync(join(tmpdir(), "suco-azure-devops-writes-"));
beforeAll(() => addFor(home, "azure-devops"));
afterAll(async () => {
  rmSync(home, { recursive: true, force: true });
  await server.stop(true);
});
const env = { AZURE_DEVOPS_URL: BASE, AZURE_DEVOPS_TOKEN: TOKEN };
const run = async (name: string, input: object, speed = 1) => {
  const around = { folder: home, env, speed };
  const { output, text: shown } = await runAbility(name, input, around);
  for (const secret of [TOKEN, BASIC, "@example.com"]) {
    expect(shown).not.toContain(secret);
  }
  return output;
};
const ensure = (input: object, speed?: number) =>
  run(ENSURE, { project: PROJECT, ...input }, speed);
const failure = (_tag: string, reason: string, more = {}) => ({
  error: { _tag, reason: expect.stringContaining(reason), ...more },
});
const add = (path: string, value: Schema.Json) => ({
  op: "add" as const,
  path,
  value,
});

test("an item is made one time, and capital letters do not matter", async () => {
  const input = {
    title: " Disk is full ",
    description: "See db-1",
    area: `${PROJECT}\\Payments`,
    tags: ["ops", "from an agent"],
    parent: 1,
  };
  const made = {
    id: 9,
    type: "Task",
    title: "Disk is full",
    state: "New",
    assignee: null,
    project: PROJECT,
    url: `${BASE}/_workitems/edit/9`,
  };
  expect(await ensure(input)).toEqual({ ...made, changed: true });
  expect(world.sent).toEqual([
    {
      path: `POST /${PROJECT}/_apis/wit/workitems/$Task`,
      patch: [
        add("/fields/System.Title", "Disk is full"),
        add("/fields/System.Description", "<p>See db-1</p>\n"),
        add("/fields/System.AreaPath", `${PROJECT}\\Payments`),
        add("/fields/System.Tags", "ops; from an agent"),
        add("/relations/-", {
          rel: "System.LinkTypes.Hierarchy-Reverse",
          url: `${BASE}/_apis/wit/workItems/1`,
        }),
      ],
    },
  ]);
  expect(await ensure({ title: "disk is FULL", type: "task" })).toEqual({
    ...made,
    changed: false,
  });
  expect(world.sent).toHaveLength(1);
});

test("only an open item of the same type counts", async () => {
  world.items = [
    item(1, "Slow", { "System.State": "Closed" }),
    item(2, "Slow", { "System.State": "Removed" }),
    item(3, "Slow", {
      "System.WorkItemType": "Bug",
      "System.State": "Resolved",
    }),
  ];
  expect(await ensure({ title: "Slow" })).toMatchObject({
    id: 9,
    changed: true,
  });
  // Nobody has looked at it yet, so it is open.
  expect(await ensure({ title: "Slow", type: "Bug" })).toMatchObject({
    id: 3,
    changed: false,
  });
  world.items = [item(4, "Slow", { "System.State": "In Review" })];
  expect(await ensure({ title: "Slow" })).toMatchObject({
    id: 4,
    state: "In Review",
    changed: false,
  });
});

test("an item that has another title or is closed since then does not count", async () => {
  world.queried = [item(1, "Slow")];
  for (const now of [
    item(1, "Fast"),
    item(1, "Slow", { "System.State": "Closed" }),
    item(1, "Slow", { "System.WorkItemType": "Bug" }),
    item(1, "Slow", { "System.TeamProject": "Shop" }),
  ]) {
    world.items = [now];
    expect(await ensure({ title: "Slow" })).toMatchObject({
      id: 9,
      title: "Slow",
      changed: true,
    });
  }
});

test("if more than one has the title, or somebody hides one, nothing is made", async () => {
  world.items = [item(1, "Slow"), item(2, "slow")];
  expect(await ensure({ title: "Slow" })).toMatchObject(
    failure(
      "AzureDevopsConflict",
      "More than one open Task has this title: 1, 2",
    ),
  );
  // The query finds this one, but the user of the token cannot read it.
  world.items = [item(3, "Hidden")];
  world.hidden = [3];
  expect(await ensure({ title: "Hidden" })).toMatchObject(
    failure("RequestFailed", "TF401232", { status: 404 }),
  );
  expect(world.sent).toEqual([]);
});

test("a title with a quote is only a text in the query", async () => {
  for (const title of [`It's slow`, `The "Save" button`, `a" OR "1" = "1`]) {
    expect(await ensure({ title })).toMatchObject({ title, changed: true });
    expect(await ensure({ title })).toMatchObject({ title, changed: false });
  }
  for (const title of [
    `It's "slow"`,
    `"It's`,
    "two\nlines",
    "two\u2028lines",
    " ",
    "a".repeat(256),
  ]) {
    expect(await ensure({ title })).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }
  expect(world.sent).toHaveLength(3);
});

test("the text of a bug goes where people see it, and a type that is not there is an error", async () => {
  await ensure({ title: "Pay fails", type: "bug", description: "Click" });
  expect(world.sent[0]?.patch).toEqual([
    add("/fields/System.Title", "Pay fails"),
    add(`/fields/${STEPS}`, "<p>Click</p>\n"),
  ]);
  const type = `Epic" OR [System.Id] > 0`;
  expect(await ensure({ title: "Pay", type })).toMatchObject(
    failure("RequestFailed", "VS402323", { status: 404 }),
  );
  expect(world.queries).toHaveLength(1);
  expect(world.sent).toHaveLength(1);
});

test("people see Markdown as it should be, and HTML in it stays a text", async () => {
  const comment = [
    "## Why\r\n\r\nOn **db-1**:\r\nno space, see https://example.com/a?b=1&c=2",
    "- [x] [the log](https://example.com/log)\n- <script>x</script><img src=x onerror=y>",
    '```sh\ncurl -X POST \\\n  "$URL"\n```',
  ].join("\n\n");
  await run(UPDATE, { id: 1, comment });
  expect(world.sent[0]?.patch[1]).toEqual(
    add(
      "/fields/System.History",
      `<h2>Why</h2>
<p>On <strong>db-1</strong>:<br />
no space, see <a href="https://example.com/a?b=1&amp;c=2">https://example.com/a?b=1&amp;c=2</a></p>
<ul>
<li>[x] <a href="https://example.com/log">the log</a></li>
<li>&lt;script&gt;x&lt;/script&gt;&lt;img src=x onerror=y&gt;</li>
</ul>
<pre><code class="language-sh">curl -X POST \\
  &quot;$URL&quot;
</code></pre>
`,
    ),
  );
  // None of these is what it looks like.
  for (const harmless of [
    "ssh ada@<host>",
    "`![a](b)`",
    "if (![1].includes(x))",
    "[mail](mailto:ops@example.org)",
  ]) {
    expect(await run(UPDATE, { id: 1, comment: harmless })).toMatchObject({
      changed: true,
    });
  }
});

test("with a text that people should not get, nothing goes out", async () => {
  const id = "d291b0c4-a05c-4ea6-8df1-4b41d5f39eff";
  for (const refused of [
    `Look, @<${id}>`,
    `Look, &#64;\\<${id.toUpperCase()}>`,
    "![pixel](https://example.com/p.png)",
    "[x](javascript:alert(1))",
    "[x](&#106;avascript:alert(1))",
    "[x]\n\n[x]: data:text/html,x",
    "[the code](src/index.ts)",
    " \n",
    "[only]: https://example.com",
  ]) {
    for (const answered of [
      await run(UPDATE, { id: 1, state: "Active", comment: refused }),
      await ensure({ title: "New", description: refused }),
    ]) {
      expect(answered).toMatchObject({
        _tag: "InvalidAbilityInput",
        issue: expect.stringContaining("Suco sends no empty text, no picture"),
      });
    }
  }
  for (const wrong of [{ parent: 0 }, { tags: ["a;b"] }, { project: ".." }]) {
    expect(await ensure({ title: "New", ...wrong })).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }
  expect(world.sent).toEqual([]);
});

test("state, assignee and comment are one change, and the answer has both sides", async () => {
  const input = { id: 1, state: "in review", assignee: "ada@example.com" };
  expect(await run(UPDATE, { ...input, comment: "Ready" })).toEqual({
    id: 1,
    type: "Task",
    title: "Pay by card",
    state: "In Review",
    assignee: "Ada",
    project: PROJECT,
    url: `${BASE}/_workitems/edit/1`,
    before: { state: "New", assignee: null },
    changed: true,
  });
  expect(world.sent).toEqual([
    {
      path: "PATCH /_apis/wit/workitems/1",
      patch: [
        { op: "test", path: "/rev", value: 4 },
        { op: "add", path: "/fields/System.State", value: "In Review" },
        {
          op: "add",
          path: "/fields/System.AssignedTo",
          value: "ada@example.com",
        },
        {
          op: "add",
          path: "/fields/System.History",
          value: "<p>Ready</p>\n",
        },
      ],
    },
  ]);
  // All of it is so already.
  const now = { state: "In Review", assignee: "Ada" };
  expect(await run(UPDATE, input)).toMatchObject({
    ...now,
    before: now,
    changed: false,
  });
  world.sent = [];
  expect(await run(UPDATE, { id: 1, state: "In Review" })).toMatchObject({
    ...now,
    changed: false,
  });
  expect(world.sent).toEqual([]);
});

test("a wrong state names those of the type, and a rule has the words of Azure DevOps", async () => {
  const old = item(1, "Pay by card", { "Custom.Needs": "Reason" });
  world.items = [old];
  expect(
    await run(UPDATE, { id: 1, state: "Done", comment: "x" }),
  ).toMatchObject(
    failure(
      "AzureDevopsConflict",
      "A Task cannot have the state Done. Possible: New, Active, In Review, Closed, Removed",
    ),
  );
  expect(world.sent).toEqual([]);
  expect(
    await run(UPDATE, { id: 1, state: "Active", comment: "x" }),
  ).toMatchObject(
    failure("RequestFailed", "TF401320: Rule Error for field Reason", {
      status: 400,
    }),
  );
  expect(await run(UPDATE, { id: 1, assignee: "Eve" })).toMatchObject(
    failure("RequestFailed", "'Eve' is unknown", { status: 400 }),
  );
  expect(world.items).toEqual([old]);
  expect(await run(UPDATE, { id: 7, state: "Active" })).toMatchObject(
    failure("RequestFailed", "TF401232", { status: 404 }),
  );
});

test("if somebody was faster, nothing of theirs is lost", async () => {
  const theirs = {
    ...item(1, "Pay by card", { "System.State": "Closed" }),
    rev: 5,
  };
  world.meanwhile = () => {
    world.items = [theirs];
  };
  expect(await run(UPDATE, { id: 1, state: "Active" })).toMatchObject(
    failure("RequestFailed", "Test Operation for path /rev failed", {
      status: 412,
    }),
  );
  expect(world.items).toEqual([theirs]);
});

test("if nobody knows what happened, the error says so, and nothing goes out again", async () => {
  const cases: ReadonlyArray<
    readonly [() => Response | Promise<Response>, number]
  > = [
    [() => refuse(500, `Bad: ${BASIC} ${TOKEN}`), 1],
    [() => Response.json({ id: 9 }), 1],
    [() => new Promise<Response>(() => {}), 200],
  ];
  for (const [instead, speed] of cases) {
    world.instead = instead;
    world.sent = [];
    expect(await ensure({ title: "New" }, speed)).toMatchObject(
      failure("RequestUncertain", "It can have happened"),
    );
    expect(world.sent).toHaveLength(1);
    expect(await run(UPDATE, { id: 1, comment: "x" }, speed)).toMatchObject(
      failure("RequestUncertain", "It can have happened"),
    );
    expect(world.sent).toHaveLength(2);
  }
});

test("if the answer for a new item is lost, the next call finds the item", async () => {
  world.instead = () => {
    world.items.push(item(9, "New"));
    return refuse(502, "Bad gateway");
  };
  expect(await ensure({ title: "New" })).toMatchObject(
    failure("RequestUncertain", "It can have happened", { status: 502 }),
  );
  expect(await ensure({ title: "New" })).toMatchObject({
    id: 9,
    changed: false,
  });
  expect(world.sent).toHaveLength(1);
});

test("a token that may only read is an error of the sign-in, and nothing has changed", async () => {
  world.instead = signIn;
  const input = { id: 1, comment: "x" };
  const page = await run(UPDATE, input);
  expect(page).toMatchObject(
    failure("RequestFailed", "without the right for this. HTTP 203"),
  );
  expect(JSON.stringify(page)).not.toContain("can have happened");
  world.instead = () => refuse(401, `TF400813: ${TOKEN} is not authorized`);
  expect(await run(UPDATE, input)).toMatchObject(
    failure("RequestFailed", "for this. HTTP 401", { status: 401 }),
  );
  world.instead = () => refuse(403, "TF237111: You do not have permissions");
  expect(await ensure({ title: "New" })).toMatchObject(
    failure("RequestFailed", "TF237111", { status: 403 }),
  );
});

test("as a program, a change ends", async () => {
  const around = { folder: home, env };
  const input = { id: 1, comment: "Done" };
  const { output } = await runAbility(UPDATE, input, around, asProgram);
  expect(output).toMatchObject({ changed: true });
});
