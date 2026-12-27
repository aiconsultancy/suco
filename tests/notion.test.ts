import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const TOKEN = "ntn_secret_token_0123456789";
const PAGE = "1f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const DATABASE = "2f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const TASKS = "3f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const TWO = "4f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const HIDDEN = "5f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const PERSON = "6f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const plain = (id: string) => id.replaceAll("-", "");

type Json = Readonly<Record<string, unknown>>;
interface Asked {
  readonly path: string;
  readonly only: ReadonlyArray<string>;
  readonly version: string | null;
  readonly body: Json;
}
const world: {
  asked: Array<Asked>;
  markdown: string;
  truncated: boolean;
  capped: boolean;
  refusal: (() => Response) | undefined;
} = {
  asked: [],
  markdown: "",
  truncated: false,
  capped: false,
  refusal: undefined,
};

/** The forms are from https://developers.notion.com/reference for the version 2026-12-01. */
const words = (...parts: ReadonlyArray<string>) =>
  parts.map((content) => ({
    type: "text",
    text: { content, link: null },
    annotations: {
      bold: false,
      italic: false,
      strikethrough: false,
      underline: false,
      code: false,
      color: "default",
    },
    plain_text: content,
    href: null,
  }));
const EMAIL = "ada@example.com";
const user = {
  object: "user",
  id: PERSON,
  type: "person",
  person: { email: EMAIL },
};
const option = (name: string) => ({ id: name, name, color: "red" });
const choice = (name: string) => ({ ...option(name), description: null });
const day = (start: string, end: string | null = null) => ({
  start,
  end,
  time_zone: null,
});
const VALUES: Readonly<Record<string, Json>> = {
  Name: { id: "title", type: "title", title: words("Fix ", "login") },
  Status: { type: "status", status: option("In review") },
  Priority: { type: "select", select: null },
  Tags: { type: "multi_select", multi_select: [option("api"), option("web")] },
  Estimate: { type: "number", number: 0 },
  Due: { type: "date", date: day("2026-12-30", "2026-12-31") },
  Owner: { type: "people", people: [{ ...user, name: "Ada" }, user] },
  Team: { type: "people", people: Array.from({ length: 25 }, () => user) },
  Projects: { type: "relation", relation: [{ id: PAGE }], has_more: true },
  Files: {
    type: "files",
    files: [
      { name: "a.pdf", type: "external", external: { url: "https://a.io" } },
    ],
  },
  Number: { type: "unique_id", unique_id: { number: 42, prefix: "TASK" } },
  Late: { type: "formula", formula: { type: "boolean", boolean: false } },
  Broken: {
    type: "formula",
    formula: { type: "unsupported", unsupported: {} },
  },
  Dates: {
    type: "rollup",
    rollup: {
      type: "array",
      array: [
        { type: "date", date: day("2026-01-01") },
        { type: "number", number: 5 },
      ],
      function: "show_original",
    },
  },
  Sum: {
    type: "rollup",
    rollup: { type: "incomplete", incomplete: {}, function: "sum" },
  },
  Mixed: {
    type: "rollup",
    rollup: {
      type: "array",
      array: [
        { type: "number", number: 5 },
        { type: "unsupported", unsupported: {} },
      ],
      function: "show_original",
    },
  },
  Office: { type: "place", place: { lat: 1, lon: 2, name: "Home" } },
  Author: { type: "created_by", created_by: user },
  Checked: {
    type: "verification",
    verification: { state: "verified", verified_by: user, date: null },
  },
};
const DEFINITIONS: Readonly<Record<string, Json>> = {
  Name: { type: "title", title: {} },
  Status: {
    type: "status",
    status: {
      default_option: "To do",
      options: ["To do", "In review", "Done"].map(choice),
      groups: ["To-do", "In progress", "Complete"].map((name) => ({
        ...option(name),
        option_ids: [],
      })),
    },
  },
  Tags: { type: "multi_select", multi_select: { options: [choice("api")] } },
  Estimate: { type: "number", number: { format: "number" } },
  Owner: { type: "people", people: {} },
  Projects: {
    type: "relation",
    relation: {
      database_id: DATABASE,
      data_source_id: TWO,
      limit: null,
      type: "single_property",
      single_property: {},
    },
  },
};
const withId = (all: Readonly<Record<string, Json>>, more: Json = {}) =>
  Object.fromEntries(
    Object.entries(all).map(([name, one]) => [
      name,
      { id: "x%3A", ...one, ...("description" in more && { ...more, name }) },
    ]),
  );
/** What a page, a data source and a database all have. */
const common = (id: string) => ({
  created_time: "2026-12-01T09:00:00.000Z",
  last_edited_time: "2026-12-20T09:00:00.000Z",
  created_by: user,
  last_edited_by: user,
  icon: null,
  cover: null,
  in_trash: false,
  is_locked: false,
  url: `https://app.notion.com/p/${plain(id)}`,
  public_url: null,
});
const page = (id: string, properties: Json) => ({
  object: "page",
  id,
  ...common(id),
  is_archived: true,
  parent: {
    type: "data_source_id",
    data_source_id: TASKS,
    database_id: DATABASE,
  },
  properties,
});
const DATABASE_FIELDS = {
  ...common(DATABASE),
  title: words("Tasks"),
  description: [],
  is_inline: false,
  database_type: "tasks",
};
const source = {
  object: "data_source",
  id: TASKS,
  ...DATABASE_FIELDS,
  parent: { type: "database_id", database_id: DATABASE },
  database_parent: { type: "workspace", workspace: true },
  properties: withId(DEFINITIONS, { description: null }),
};
const error = (status: number, code: string, message: string) =>
  Response.json({ object: "error", status, code, message }, { status });
const missing = (what: string, id: string) =>
  error(
    404,
    "object_not_found",
    `Could not find ${what} with ID: ${id}. Make sure the relevant pages and databases are shared with your connection "Agent".`,
  );
const listOf = (results: ReadonlyArray<unknown>, next: string | null) =>
  Response.json({
    object: "list",
    type: "page_or_data_source",
    page_or_data_source: {},
    results,
    has_more: next !== null,
    next_cursor: next,
    ...(world.capped && {
      request_status: {
        type: "incomplete",
        incomplete_reason: "query_result_limit_reached",
      },
    }),
  });

const answerTo = ({ path, only, body }: Asked) => {
  const [, , kind = "", id = "", what] = path.split("/");
  const dashed = [PAGE, DATABASE, TASKS, TWO].find(
    (one) => plain(one) === plain(id),
  );
  if (kind === "search") {
    const untitled = page(
      HIDDEN,
      withId({ title: { type: "title", title: [] } }),
    );
    return listOf(
      [
        page(PAGE, withId({ Name: VALUES["Name"] ?? {} })),
        { object: "page", id: TWO },
        untitled,
        source,
        { object: "data_source", id: DATABASE, properties: source.properties },
      ],
      body["start_cursor"] === undefined ? "cursor-2" : null,
    );
  }
  if (kind === "pages" && dashed === PAGE) {
    return Response.json(
      what === "markdown"
        ? {
            object: "page_markdown",
            id: PAGE,
            markdown: world.markdown,
            truncated: world.truncated,
            unknown_block_ids: world.truncated ? [HIDDEN] : [],
          }
        : page(PAGE, withId(VALUES)),
    );
  }
  if (kind === "databases" && (dashed === DATABASE || dashed === TWO)) {
    const names = dashed === DATABASE ? ["Tasks"] : ["Tasks", "Old tasks"];
    return Response.json({
      object: "database",
      id: dashed,
      ...DATABASE_FIELDS,
      parent: { type: "workspace", workspace: true },
      show_data_source_title: true,
      data_sources: names.map((name, at) => ({
        id: at ? HIDDEN : TASKS,
        name,
      })),
    });
  }
  // The documentation does not say if the ID of another kind gives this or a 404.
  if (kind === "databases" && dashed === TASKS && world.capped) {
    return error(400, "validation_error", "This is a data source");
  }
  if (kind === "data_sources" && dashed === TASKS) {
    if (what === undefined) {
      return Response.json(source);
    }
    const unknown = only.find((name) => !(name in DEFINITIONS));
    if (unknown !== undefined) {
      return error(400, "validation_error", `No property: ${unknown}`);
    }
    if (JSON.stringify(body["filter"])?.includes('"equals":"five"')) {
      return error(400, "validation_error", "body failed validation");
    }
    const shown = Object.entries(VALUES).filter(([name]) =>
      only.length > 0 ? only.includes(name) : name === "Name",
    );
    return listOf(
      [
        { object: "page", id: HIDDEN },
        page(PAGE, withId(Object.fromEntries(shown))),
      ],
      world.capped ? null : "cursor-2",
    );
  }
  return missing(kind.slice(0, -1), id);
};

let server: ReturnType<typeof Bun.serve> | undefined;
let home = "";
const run = async (name: string, input: Json, env: Json = {}) => {
  const child = Bun.spawn(
    [process.execPath, MAIN, "run", name, "--input", "-"],
    {
      cwd: home,
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        SUCO_DATA: "memory",
        NOTION_API_KEY: TOKEN,
        NOTION_API_URL: `http://127.0.0.1:${String(server?.port)}/`,
        ...env,
      },
      stdin: new TextEncoder().encode(JSON.stringify(input)),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const text = code === 0 ? out : err;
  const output: unknown = JSON.parse(text);
  return { code, text, output };
};

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-notion-"));
  addFor(home, "notion");
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const { pathname, searchParams } = new URL(request.url);
      const text = await request.text();
      const asked = {
        path: pathname,
        only: searchParams.getAll("filter_properties"),
        version: request.headers.get("notion-version"),
        body: Schema.decodeSync(
          Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
        )(text === "" ? "{}" : text),
      };
      world.asked.push(asked);
      if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) {
        return error(401, "unauthorized", "API token is invalid.");
      }
      return world.refusal?.() ?? answerTo(asked);
    },
  });
});
beforeEach(() => {
  world.asked = [];
  world.markdown = "Hello\n";
  world.truncated = false;
  world.capped = false;
  world.refusal = undefined;
});
afterAll(() => {
  void server?.stop(true);
  rmSync(home, { recursive: true, force: true });
});

test("find-notion-pages gives pages and databases with their titles, and the next part", async () => {
  const { output } = await run("find-notion-pages", { title: "login" });
  expect(output).toEqual({
    pages: [
      {
        kind: "page",
        title: "Fix login",
        id: PAGE,
        url: `https://app.notion.com/p/${plain(PAGE)}`,
        last_edited_time: "2026-12-20T09:00:00.000Z",
      },
      expect.objectContaining({ kind: "page", title: "", id: HIDDEN }),
      {
        kind: "database",
        title: "Tasks",
        id: TASKS,
        url: `https://app.notion.com/p/${plain(DATABASE)}`,
        last_edited_time: "2026-12-20T09:00:00.000Z",
      },
    ],
    unreadable: [TWO, DATABASE],
    more: true,
    next: "cursor-2",
  });
  const last = await run("find-notion-pages", {
    kind: "database",
    from: "cursor-2",
  });
  expect(last.output).toMatchObject({ more: false, next: null });
  expect(world.asked).toEqual([
    {
      path: "/v1/search",
      only: [],
      version: "2026-12-01",
      body: { query: "login", page_size: 25 },
    },
    {
      path: "/v1/search",
      only: [],
      version: "2026-12-01",
      body: {
        filter: { property: "object", value: "data_source" },
        sort: { timestamp: "last_edited_time", direction: "descending" },
        start_cursor: "cursor-2",
        page_size: 25,
      },
    },
  ]);
});

test("read-notion-page gives short values, and names those that are not whole", async () => {
  world.truncated = true;
  const { output, text } = await run("read-notion-page", { page: PAGE });
  expect(text).not.toContain(EMAIL);
  expect(output).toEqual({
    id: PAGE,
    url: `https://app.notion.com/p/${plain(PAGE)}`,
    last_edited_time: "2026-12-20T09:00:00.000Z",
    properties: {
      Name: "Fix login",
      Status: "In review",
      Priority: null,
      Tags: ["api", "web"],
      Estimate: 0,
      Due: day("2026-12-30", "2026-12-31"),
      Owner: [{ id: PERSON, name: "Ada" }, { id: PERSON }],
      Team: Array.from({ length: 25 }, () => ({ id: PERSON })),
      Projects: [PAGE],
      Files: ["a.pdf"],
      Number: { number: 42, prefix: "TASK" },
      Late: false,
      Broken: null,
      Dates: [day("2026-01-01"), 5],
      Sum: null,
      Mixed: null,
      Office: { lat: 1, lon: 2, name: "Home" },
      Author: { id: PERSON },
      Checked: { state: "verified" },
    },
    incomplete: ["Team", "Projects", "Broken", "Sum", "Mixed"],
    is_archived: true,
    in_trash: false,
    text: "Hello\n",
    length: 6,
    next: null,
    gaps: true,
  });
});

test("read-notion-page gives a long page in parts that make the whole text, and no part of the token", async () => {
  const line = `${"a".repeat(98)}é\n`;
  world.markdown = `${line.repeat(199)}${"b".repeat(90)}\n${"😀".repeat(19_995)}${TOKEN}end`;
  const Part = Schema.Struct({
    text: Schema.String,
    length: Schema.Int,
    next: Schema.NullOr(Schema.Int),
    gaps: Schema.Boolean,
  });
  const parts: Array<typeof Part.Type> = [];
  let from: number | null = 0;
  while (from !== null && parts.length < 9) {
    const { output } = await run("read-notion-page", { page: PAGE, from });
    const part: typeof Part.Type = Schema.decodeUnknownSync(Part)(output);
    parts.push(part);
    from = part.next;
  }
  const whole = world.markdown.replace(TOKEN, "<redacted>");
  expect(parts.map(({ text }) => text).join("")).toBe(whole);
  expect(parts).toHaveLength(3);
  expect(parts[0]?.text.endsWith("b\n")).toBe(true);
  expect(parts[2]?.text).toBe("cted>end");
  expect(parts[0]).toMatchObject({ length: whole.length, gaps: false });
});

test("the ID comes from each form of an address, and a wrong one asks nothing", async () => {
  const id = plain(PAGE);
  const outputs = await Promise.all(
    [
      id,
      `https://www.notion.so/team/Fix-login-${id}?pvs=4#${plain(HIDDEN)}`,
      `https://app.notion.com/p/${id}/`,
      `https://www.notion.so/team/${plain(DATABASE)}?v=${plain(HIDDEN)}&p=${id}&pm=s`,
    ].map((address) => run("read-notion-page", { page: address })),
  );
  expect(outputs.map(({ code }) => code)).toEqual([0, 0, 0, 0]);
  const count = world.asked.length;
  const wrong = await Promise.all(
    [
      "Roadmap",
      `see ${id}`,
      `${id}0`,
      "https://www.notion.so/team/Roadmap",
      `https://www.notion.so/team/Roadmap?v=${id}`,
    ].map((address) => run("read-notion-page", { page: address })),
  );
  for (const { output } of wrong) {
    expect(output).toMatchObject({ _tag: "InvalidAbilityInput" });
  }
  expect(world.asked).toHaveLength(count);
});

test("query-notion-database finds the data source of an address, and sends a filter with types", async () => {
  const { output } = await run("query-notion-database", {
    database: `https://www.notion.so/team/${plain(DATABASE)}?v=${plain(HIDDEN)}&p=${plain(PAGE)}`,
    where: [
      { property: "Status", operator: "group_does_not_equal", value: "Fertig" },
      { property: "Tags", operator: "contains", value: ["api"] },
      { property: "Owner", operator: "is_empty" },
      { property: "Estimate", operator: "equals", value: 0 },
    ],
    sorts: [{ property: "Estimate", direction: "ascending" }],
    show: ["Status", "Projects"],
    from: "cursor-1",
  });
  expect(output).toEqual({
    title: "Tasks",
    properties: {
      Name: { type: "title" },
      Status: {
        type: "status",
        status: {
          options: ["To do", "In review", "Done"],
          groups: ["To-do", "In progress", "Complete"],
        },
      },
      Tags: { type: "multi_select", multi_select: { options: ["api"] } },
      Estimate: { type: "number" },
      Owner: { type: "people" },
      Projects: { type: "relation", relation: { data_source_id: TWO } },
    },
    rows: [
      {
        id: PAGE,
        url: `https://app.notion.com/p/${plain(PAGE)}`,
        last_edited_time: "2026-12-20T09:00:00.000Z",
        properties: {
          Name: "Fix login",
          Status: "In review",
          Projects: [PAGE],
        },
        incomplete: ["Projects"],
      },
    ],
    unreadable: [HIDDEN],
    more: true,
    next: "cursor-2",
  });
  expect(world.asked.map(({ path }) => path)).toEqual([
    `/v1/databases/${plain(DATABASE)}`,
    `/v1/data_sources/${TASKS}`,
    `/v1/data_sources/${TASKS}/query`,
  ]);
  expect(world.asked[2]).toMatchObject({
    only: ["Name", "Status", "Projects"],
    body: {
      filter: {
        and: [
          { property: "Status", status: { group_does_not_equal: "Fertig" } },
          { property: "Tags", multi_select: { contains: ["api"] } },
          { property: "Owner", people: { is_empty: true } },
          { property: "Estimate", number: { equals: 0 } },
        ],
      },
      sorts: [{ property: "Estimate", direction: "ascending" }],
      start_cursor: "cursor-1",
      page_size: 50,
      result_type: "page",
    },
  });
});

test("query-notion-database gives all properties if it gets only a database, and says if Notion stopped at 10,000 rows", async () => {
  world.capped = true;
  const { output } = await run("query-notion-database", { database: TASKS });
  expect(output).toMatchObject({ more: true, next: null });
  expect(world.asked).toHaveLength(3);
  expect(world.asked[2]).toMatchObject({
    only: Object.keys(DEFINITIONS),
    body: {
      sorts: [{ timestamp: "last_edited_time", direction: "descending" }],
      page_size: 50,
      result_type: "page",
    },
  });
  expect(world.asked[2]?.body).not.toHaveProperty("filter");
});

test("query-notion-database says what does not fit the database", async () => {
  const where = (property: string, value: unknown) => ({
    database: TASKS,
    where: [{ property, operator: "equals", value }],
  });
  const [property, missed, form, show, two] = await Promise.all([
    run("query-notion-database", where("State", "Done")),
    run("query-notion-database", where("Status", ["Done", "Finished"])),
    run("query-notion-database", where("Estimate", "five")),
    run("query-notion-database", { database: TASKS, show: ["State"] }),
    run("query-notion-database", { database: TWO }),
  ]);
  const mismatch = (reason: string) => ({
    error: {
      _tag: "NotionMismatch",
      reason: expect.stringMatching(new RegExp(reason, "u")),
    },
  });
  const properties = {
    Status: { status: { options: ["To do", "In review", "Done"] } },
    Estimate: { type: "number" },
  };
  const wrong: ReadonlyArray<readonly [unknown, string]> = [
    [property.output, 'no property "State"'],
    [missed.output, "no option Finished"],
    [form.output, "HTTP 400[^]*body failed validation"],
    [show.output, "No property: State"],
  ];
  for (const [output, reason] of wrong) {
    expect(output).toMatchObject(mismatch(reason));
    expect(output).toMatchObject({ error: { properties } });
  }
  expect(two.output).toMatchObject(
    mismatch(String.raw`2 data sources[^]*Old tasks \(${HIDDEN}\)`),
  );
});

test("a page or a database that is not there is mostly not shared, and the error says how to share it", async () => {
  const [read, query] = await Promise.all([
    run("read-notion-page", { page: HIDDEN }),
    run("query-notion-database", { database: HIDDEN }),
  ]);
  for (const { code, output } of [read, query]) {
    expect(code).toBe(1);
    expect(output).toMatchObject({
      error: {
        _tag: "RequestFailed",
        status: 404,
        reason: expect.stringMatching(
          /connection \\"Agent\\"[^]*Add connection/u,
        ),
      },
    });
  }
});

test("other errors say what Notion said, without the token", async () => {
  const input = { title: "login" };
  const none = await run("find-notion-pages", input, { NOTION_API_KEY: "" });
  const wrong = await run("find-notion-pages", input, {
    NOTION_API_KEY: "ntn_another_token",
  });
  expect(wrong.output).toMatchObject({
    error: {
      _tag: "RequestFailed",
      status: 401,
      reason: expect.stringContaining("API token is invalid."),
    },
  });
  expect(none.code).toBe(1);

  world.refusal = () => error(403, "restricted_resource", `No: ${TOKEN}`);
  const refused = await run("find-notion-pages", input);
  expect(refused.output).toMatchObject({
    error: { _tag: "RequestFailed", status: 403 },
  });
  expect(refused.text).not.toContain(TOKEN);

  // Suco must not say that Notion gave only the ID of this one.
  world.refusal = () => listOf([{ object: "page", id: PAGE, url: "" }], null);
  const changed = await run("find-notion-pages", input);
  expect(changed.output).toMatchObject({
    error: { reason: expect.stringContaining("Suco cannot read the answer") },
  });

  world.asked = [];
  world.refusal = () =>
    Response.json(
      { object: "error", status: 429, code: "rate_limited", message: "Slow" },
      { status: 429, headers: { "retry-after": "42" } },
    );
  const busy = await run("find-notion-pages", input);
  expect(busy.output).toMatchObject({
    error: { status: 429, reason: expect.stringContaining("wait 42") },
  });
  expect(world.asked).toHaveLength(1);
});
