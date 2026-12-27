import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

const TOKEN = "token-of-nobody";
const PAGE = "1f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const DATABASE = "2f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const TASKS = "3f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const TWO = "4f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const HIDDEN = "5f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const PERSON = "6f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const plain = (id: string) => id.replaceAll("-", "");

type Json = Readonly<Record<string, unknown>>;
interface Asked {
  readonly method?: string;
  readonly path: string;
  readonly only: ReadonlyArray<string>;
  readonly version: string | null;
  readonly body: Json;
  readonly from?: number;
}
const world: {
  asked: Array<Asked>;
  markdown: string;
  truncated: boolean;
  capped: boolean;
  refusal: (() => Response) | undefined;
  /** What is below the page, and the rows of the database that a look for a title finds. */
  below: Array<{ id: string; title?: string; in_trash?: boolean }>;
  rows: Array<{ id: string; title: string }>;
  properties: Readonly<Record<string, Json>>;
  parent: Json;
  /** Each request that changes something, with its method. */
  changes: Array<Json>;
  /** What comes instead of the answer to a change, which is done all the same. */
  lost: (() => Response) | undefined;
} = {
  asked: [],
  markdown: "",
  truncated: false,
  capped: false,
  refusal: undefined,
  below: [],
  rows: [],
  properties: {},
  parent: {},
  changes: [],
  lost: undefined,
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
  Due: { type: "date", date: {} },
  Priority: { type: "select", select: { options: [choice("High")] } },
  Urgent: { type: "checkbox", checkbox: {} },
  Note: { type: "rich_text", rich_text: {} },
  Mail: { type: "email", email: {} },
  Late: { type: "formula", formula: { expression: "false" } },
  Link: { type: "url", url: {} },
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
  parent: world.parent,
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

/** A look for a title. The documentation does not say if capital letters matter, so here they do not. */
const titleAsked = (body: Json) => {
  const Look = Schema.Struct({
    filter: Schema.Struct({
      title: Schema.Struct({ equals: Schema.String }),
    }),
  });
  return Schema.is(Look)(body) ? body.filter.title.equals : undefined;
};
const NEW = "7f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
const isText = Schema.is(
  Schema.Array(
    Schema.Struct({ text: Schema.Struct({ content: Schema.String }) }),
  ),
);
const isName = Schema.is(Schema.Struct({ name: Schema.String }));
const isNames = Schema.is(Schema.Array(Schema.Struct({ name: Schema.String })));
/** What Notion makes of a value that it takes. */
const saved = (type: string, value: unknown): Json => {
  if (isText(value)) {
    return { type, [type]: words(...value.map(({ text }) => text.content)) };
  }
  if (isName(value)) {
    return { type, [type]: option(value.name) };
  }
  return {
    type,
    [type]:
      type === "multi_select" && isNames(value)
        ? value.map(({ name }) => option(name))
        : value,
  };
};
const Properties = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, Schema.Unknown),
);
const New = Schema.Struct({
  parent: Schema.Record(Schema.String, Schema.String),
  properties: Properties,
});
const takeAll = (properties: typeof Properties.Type) =>
  Object.fromEntries(
    Object.entries(properties).map(([name, value]) => {
      const [[type, inner] = ["", null]] = Object.entries(value);
      return [name, saved(type, inner)];
    }),
  );
const titleIn = (properties: typeof Properties.Type) =>
  Object.values(properties)
    .flatMap(({ title }) => (isText(title) ? title : []))
    .map(({ text }) => text.content)
    .join("");
const change = ({ method, path, body }: Asked) => {
  world.changes.push({ method, path, ...body });
  if (path.endsWith("/markdown")) {
    world.markdown += "\nMore";
    const warnings = [{ code: "unsupported_tag", message: "What is <x>?" }];
    return Response.json({
      object: "page_markdown",
      id: PAGE,
      markdown: world.markdown,
      truncated: false,
      unknown_block_ids: [],
      ...(world.truncated && { warnings }),
    });
  }
  if (method === "PATCH") {
    const { properties } = Schema.decodeUnknownSync(
      Schema.Struct({ properties: Properties }),
    )(body);
    world.properties = { ...world.properties, ...takeAll(properties) };
    return Response.json(page(PAGE, withId(world.properties)));
  }
  const { parent, properties } = Schema.decodeUnknownSync(New)(body);
  const list = parent["page_id"] === undefined ? world.rows : world.below;
  list.push({ id: NEW, title: titleIn(properties) });
  return Response.json(page(NEW, withId(takeAll(properties))));
};

const answerTo = (asked: Asked) => {
  const { method, path, only, body } = asked;
  const [, , kind = "", id = "", what] = path.split("/");
  const dashed = [PAGE, DATABASE, TASKS, TWO].find(
    (one) => plain(one) === plain(id),
  );
  if (method === "PATCH" || (kind === "pages" && method === "POST")) {
    const answer = change(asked);
    return world.lost?.() ?? answer;
  }
  if (kind === "blocks" && dashed === PAGE) {
    const { from = 0 } = asked;
    const blocks = world.below.slice(from, from + 100);
    const end = from + 100;
    return Response.json({
      object: "list",
      type: "block",
      block: {},
      results: blocks.map(({ id: block, title, in_trash = false }) => ({
        object: "block",
        id: block,
        parent: { type: "page_id", page_id: PAGE },
        created_time: "2026-12-01T09:00:00.000Z",
        last_edited_time: "2026-12-20T09:00:00.000Z",
        created_by: user,
        last_edited_by: user,
        has_children: false,
        in_trash,
        ...(title === undefined
          ? { type: "divider", divider: {} }
          : { type: "child_page", child_page: { title } }),
      })),
      has_more: end < world.below.length,
      next_cursor: end < world.below.length ? `at ${String(end)}` : null,
    });
  }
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
        : page(PAGE, withId(world.properties)),
    );
  }
  if (
    kind === "pages" &&
    [...world.rows, ...world.below].some(
      (one) => one.id === id && one.title !== "HIDDEN",
    )
  ) {
    return Response.json(page(id, {}));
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
    const wanted = titleAsked(body);
    if (wanted !== undefined) {
      const same = world.rows.filter(
        ({ title }) => title.toLowerCase() === wanted.toLowerCase(),
      );
      return listOf(
        same.map(({ id: row, title }) =>
          title === "HIDDEN"
            ? { object: "page", id: row }
            : page(
                row,
                withId({ Name: { type: "title", title: words(title) } }),
              ),
        ),
        world.capped ? "cursor-2" : null,
      );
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
const run = (
  name: string,
  input: Json,
  env: Readonly<Record<string, string>> = {},
  suco = here,
) =>
  runAbility(
    name,
    input,
    {
      folder: home,
      env: {
        NOTION_API_KEY: TOKEN,
        NOTION_API_URL: `http://127.0.0.1:${String(server?.port)}/`,
        ...env,
      },
    },
    suco,
  );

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
      const from = Number(searchParams.get("start_cursor")?.slice(3) ?? 0);
      const { method } = request;
      return world.refusal?.() ?? answerTo({ ...asked, method, from });
    },
  });
});
beforeEach(() => {
  world.asked = [];
  world.markdown = "Hello\n";
  world.truncated = false;
  world.capped = false;
  world.refusal = undefined;
  world.below = [];
  world.rows = [];
  world.properties = VALUES;
  world.parent = {
    type: "data_source_id",
    data_source_id: TASKS,
    database_id: DATABASE,
  };
  world.changes = [];
  world.lost = undefined;
});
afterAll(() => {
  void server?.stop(true);
  rmSync(home, { recursive: true, force: true });
});

test("find-notion-pages gives pages and databases with their titles, and the next part", async () => {
  const { output } = await run(
    "find-notion-pages",
    { title: "login" },
    {},
    asProgram,
  );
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
  expect(outputs.map(({ exitCode }) => exitCode)).toEqual([0, 0, 0, 0]);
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
      Due: { type: "date" },
      Priority: { type: "select", select: { options: ["High"] } },
      Urgent: { type: "checkbox" },
      Note: { type: "rich_text" },
      Mail: { type: "email" },
      Late: { type: "formula" },
      Link: { type: "url" },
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
  for (const { exitCode, output } of [read, query]) {
    expect(exitCode).toBe(1);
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
    NOTION_API_KEY: "token-of-another",
  });
  expect(wrong.output).toMatchObject({
    error: {
      _tag: "RequestFailed",
      status: 401,
      reason: expect.stringContaining("API token is invalid."),
    },
  });
  expect(none.output).toMatchObject({ error: { _tag: "SecretMissing" } });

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

const sent = (parent: Json, properties: Json, more: Json = {}) => ({
  method: "POST",
  path: "/v1/pages",
  parent,
  properties,
  notifications: { mode: "silent" },
  ...more,
});
const title = (content: string) => ({ title: [{ text: { content } }] });

test("ensure-notion-page adds a page below a page one time, and finds it after the first 100 blocks", async () => {
  world.below = [
    { id: HIDDEN, title: "weekly" },
    { id: DATABASE, title: "Weekly", in_trash: true },
    ...Array.from({ length: 150 }, () => ({ id: TWO })),
  ];
  const input = {
    parent: PAGE,
    title: "Weekly",
    text: "# Notes\n\n<callout>We ship it</callout>",
  };
  const { output } = await run("ensure-notion-page", input);
  const url = `https://app.notion.com/p/${plain(NEW)}`;
  expect(output).toEqual({ id: NEW, url, changed: true });
  const only = [
    sent(
      { page_id: PAGE },
      { title: title("Weekly") },
      { markdown: input.text },
    ),
  ];
  expect(world.changes).toEqual(only);
  const again = await run("ensure-notion-page", input);
  expect(again.output).toEqual({ id: NEW, url, changed: false });
  expect(world.changes).toEqual(only);
});

test("after a lost answer, the same call finds the row and adds no second one", async () => {
  world.rows = [{ id: HIDDEN, title: "fix login" }];
  world.lost = () =>
    error(
      503,
      "service_unavailable",
      "The change was saved, but the response could not be built in time.",
    );
  const input = {
    parent: `https://www.notion.so/team/${plain(DATABASE)}?v=${plain(HIDDEN)}`,
    title: "Fix login",
    properties: {
      Status: "To do",
      Tags: ["api"],
      Estimate: 3,
      Owner: [{ id: PERSON, name: "Ada" }],
      Projects: [PAGE],
    },
  };
  const first = await run("ensure-notion-page", input);
  expect(first.output).toMatchObject({
    error: {
      _tag: "RequestUncertain",
      reason: expect.stringContaining("The change was saved"),
    },
  });
  world.lost = undefined;
  const second = await run("ensure-notion-page", input);
  expect(second.output).toMatchObject({ id: NEW, changed: false });
  expect(world.changes).toEqual([
    sent(
      { data_source_id: TASKS },
      {
        Name: title("Fix login"),
        Status: { status: { name: "To do" } },
        Tags: { multi_select: [{ name: "api" }] },
        Estimate: { number: 3 },
        Owner: { people: [{ id: PERSON }] },
        Projects: { relation: [{ id: PAGE }] },
      },
    ),
  ]);
});

test("ensure-notion-page adds nothing if it is not sure, but `another` adds one more", async () => {
  const mismatch = (reason: string) => ({
    error: { _tag: "NotionMismatch", reason: expect.stringContaining(reason) },
  });
  world.rows = [
    { id: PAGE, title: "Call Bob" },
    { id: HIDDEN, title: "Call Bob" },
  ];
  const row = { parent: TASKS, title: "Call Bob" };
  const two = await run("ensure-notion-page", row);
  expect(two.output).toMatchObject(mismatch(`${PAGE} and ${HIDDEN}`));

  world.below = Array.from({ length: 1001 }, () => ({ id: TWO }));
  const below = { parent: PAGE, title: "Weekly" };
  const many = await run("ensure-notion-page", below);
  expect(many.output).toMatchObject(mismatch("more than 1000 blocks"));

  world.capped = true;
  const rows = await run("ensure-notion-page", { parent: TASKS, title: "New" });
  expect(rows.output).toMatchObject(mismatch("too many rows"));
  world.capped = false;

  const names = { ...row, properties: { Name: "Call Ada" } };
  const other = await run("ensure-notion-page", names);
  expect(other.output).toMatchObject(mismatch('"Name" is the title'));

  const status = { ...below, another: true, properties: { Status: "Done" } };
  const noRow = await run("ensure-notion-page", status);
  expect(noRow.output).toMatchObject(mismatch('no property "Status"'));
  expect(world.changes).toEqual([]);

  const more = await run("ensure-notion-page", { ...row, another: true });
  expect(more.output).toMatchObject({ id: NEW, changed: true });
  expect(world.changes).toHaveLength(1);
});

test("nobody knows if a row that the connection cannot read has the title", async () => {
  world.rows = [{ id: NEW, title: "HIDDEN" }];
  const input = { parent: TASKS, title: "hidden" };
  const { output } = await run("ensure-notion-page", input);
  expect(output).toMatchObject({
    error: {
      _tag: "NotionMismatch",
      reason: expect.stringContaining(`can be this one: ${NEW}`),
    },
  });
  expect(world.asked.map(({ body }) => body)).toContainEqual({
    filter: { property: "Name", title: { equals: "hidden" } },
    result_type: "page",
  });
  expect(world.changes).toEqual([]);
});

const update = (properties: Json) =>
  run("update-notion-page", { page: PAGE, properties });

test("update-notion-page changes only what is named, and nothing if it is so already", async () => {
  const long = "😀".repeat(1500);
  const properties = { Status: "Done", Name: long, Estimate: 0 };
  const { output } = await update(properties);
  expect(output).toEqual({
    changed: true,
    before: { Status: "In review", Name: "Fix login", Estimate: 0 },
    after: {
      id: PAGE,
      url: `https://app.notion.com/p/${plain(PAGE)}`,
      last_edited_time: "2026-12-20T09:00:00.000Z",
      properties,
      incomplete: [],
    },
  });
  const pieces = [1000, 500].map((count) => ({
    text: { content: "😀".repeat(count) },
  }));
  const changes = [
    {
      method: "PATCH",
      path: `/v1/pages/${PAGE}`,
      properties: {
        Status: { status: { name: "Done" } },
        Name: { title: pieces },
        Estimate: { number: 0 },
      },
      notifications: { mode: "silent" },
    },
  ];
  expect(world.changes).toEqual(changes);
  const same = {
    ...properties,
    Due: { start: "2026-12-30", end: "2026-12-31" },
    Owner: [{ id: PERSON }, { id: PERSON }],
  };
  const again = await update(same);
  expect(again.output).toMatchObject({ changed: false });
  expect(world.changes).toEqual(changes);
});

test("update-notion-page changes the title of a page that is no row", async () => {
  world.parent = { type: "page_id", page_id: TWO };
  world.properties = { title: { type: "title", title: words("Old") } };
  const { output } = await update({ title: "New" });
  expect(output).toMatchObject({
    changed: true,
    before: { title: "Old" },
    after: { properties: { title: "New" } },
  });
  const status = await update({ Status: "Done" });
  expect(status.output).toMatchObject({ error: { _tag: "NotionMismatch" } });
  expect(world.changes).toHaveLength(1);
});

test("each value goes to Notion in its own form, and can be made empty", async () => {
  const at = { start: "2026-12-30T09:00:00+01:00", end: null };
  const cases: ReadonlyArray<readonly [Json, Json]> = [
    [
      {
        Priority: "High",
        Urgent: true,
        Note: "*Call* Bob",
        Mail: EMAIL,
        Link: "https://a.io",
        Due: { start: "2026-12-30", end: "2027-01-02" },
        Estimate: 2.5,
        Owner: [{ id: PERSON, name: "Ada" }],
      },
      {
        Priority: { select: { name: "High" } },
        Urgent: { checkbox: true },
        Note: { rich_text: [{ text: { content: "*Call* Bob" } }] },
        Mail: { email: EMAIL },
        Link: { url: "https://a.io" },
        Due: { date: day("2026-12-30", "2027-01-02") },
        Estimate: { number: 2.5 },
        Owner: { people: [{ id: PERSON }] },
      },
    ],
    [{ Due: at }, { Due: { date: { ...at, time_zone: null } } }],
    [
      {
        Priority: null,
        Urgent: false,
        Note: "",
        Mail: null,
        Link: null,
        Due: null,
        Estimate: null,
        Owner: [],
        Tags: [],
      },
      {
        Priority: { select: null },
        Urgent: { checkbox: false },
        Note: { rich_text: [] },
        Mail: { email: null },
        Link: { url: null },
        Due: { date: null },
        Estimate: { number: null },
        Owner: { people: [] },
        Tags: { multi_select: [] },
      },
    ],
  ];
  for (const [properties, taken] of cases) {
    world.changes = [];
    const { output } = await update(properties);
    expect(output).toMatchObject({ changed: true });
    expect(world.changes).toMatchObject([{ method: "PATCH" }]);
    expect(world.changes[0]?.["properties"]).toEqual(taken);
  }
});

test("what does not fit changes nothing, and the error has what is possible", async () => {
  const wrong: ReadonlyArray<readonly [Json, string]> = [
    [{ Status: "Done", State: "Done" }, 'no property "State"'],
    [{ Status: "Finished" }, '"Status" has no option Finished'],
    [
      { Tags: ["api", "web"] },
      '"Tags" has no option web. Suco makes no new one',
    ],
    [{ Estimate: "five" }, '"Estimate" is a number'],
    [{ Urgent: null }, '"Urgent" is a checkbox'],
    [{ Priority: "" }, '"Priority" is a select'],
    [{ Due: "2026-12-31" }, '"Due" is a date'],
    [{ Mail: "data:text/html,a" }, '"Mail" is a email'],
    [{ Late: true }, '"Late" is a formula'],
    [{ Link: "javascript:alert(1)" }, '"Link" is a url'],
    [{ Projects: [] }, "only a part of Projects"],
  ];
  for (const [properties, reason] of wrong) {
    const { output } = await update(properties);
    expect(output).toMatchObject({
      error: {
        _tag: "NotionMismatch",
        reason: expect.stringContaining(reason),
      },
    });
  }
  const { output } = await update({ Status: "Finished" });
  const options = ["To do", "In review", "Done"];
  expect(output).toMatchObject({
    error: { properties: { Status: { status: { options } } } },
  });
  expect(world.changes).toEqual([]);
});

test("add-notion-text adds to the end, and says what Notion did not understand", async () => {
  world.truncated = true;
  const text =
    'Costs \\$5\n\n[x](https://a.io) \\<page url="x"> <mailto:a@b.c> psql <database>';
  const { output } = await run("add-notion-text", { page: PAGE, text });
  expect(output).toEqual({ warnings: ["What is <x>?"] });
  const position = { type: "end" };
  expect(world.changes).toEqual([
    {
      method: "PATCH",
      path: `/v1/pages/${PAGE}/markdown`,
      type: "insert_content",
      insert_content: { content: text, position },
    },
  ]);
});

test("a text cannot move or change something that is there, tell somebody, or run code", async () => {
  const wrong = [
    'See <page url="https://app.notion.com/p/1">Plans</page>',
    "<page>Plans</page>",
    '<database inline="true">Plans</database >',
    '<database title=">" url="x">',
    '\\\\<PAGE\nurl = "x">',
    '<synced-block-reference url="x"></synced-block-reference>',
    '<synced_block url="x">',
    '<mention url="user://1">Ada</mention>',
    '<mention-user url="user://1"/>',
    '<mail to="a@b.c">',
    "[x](javascript:alert(1))",
    "[x]: < javascript:alert(1)",
    '<embed source="data:text/html,x">',
  ];
  for (const text of wrong) {
    const all = await Promise.all([
      run("add-notion-text", { page: PAGE, text }),
      run("ensure-notion-page", { parent: PAGE, title: "x", text }),
    ]);
    for (const { output } of all) {
      expect(output).toMatchObject({ _tag: "InvalidAbilityInput" });
    }
  }
  expect(world.asked).toEqual([]);
});

test("without a capability, the error names it", async () => {
  world.refusal = () =>
    world.asked.length > 2
      ? error(403, "restricted_resource", "Insufficient permissions")
      : answerTo(
          world.asked.at(-1) ?? { path: "", only: [], version: "", body: {} },
        );
  const { output } = await update({ Status: "Done" });
  expect(output).toMatchObject({
    error: {
      _tag: "RequestFailed",
      status: 403,
      reason: expect.stringMatching(
        /Insufficient permissions[^]*Update content/u,
      ),
    },
  });
});
