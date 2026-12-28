import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

const TOKEN = "token-of-nobody";
const REF = "abcdefghijklmnopqrst";
const PAUSED = "pausedpausedpausedab";
const LOGS = `/v1/projects/${REF}/analytics/endpoints/logs`;
const OLDEST = "select timestamp as time from logs order by timestamp limit 1";

type Json = Readonly<Record<string, unknown>>;
interface Asked {
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
}
const world: {
  asked: Array<Asked>;
  status: string;
  /** What comes for a path that ends like this, in the place of the usual answer. */
  instead: Readonly<Record<string, () => Response>>;
  security: ReadonlyArray<Json>;
  performance: ReadonlyArray<Json>;
  lines: ReadonlyArray<Json>;
  /** When the oldest line is from, of all services. */
  oldest: string | undefined;
} = {
  asked: [],
  status: "",
  instead: {},
  security: [],
  performance: [],
  lines: [],
  oldest: undefined,
};

/** The forms are from https://api.supabase.com/api/v1-json of December 2026. */
const projectOf = (ref: string, name: string, status: string) => ({
  id: ref,
  ref,
  organization_id: "acme-org",
  organization_slug: "acme-org",
  name,
  region: "eu-central-1",
  created_at: "2026-01-05T09:00:00.000Z",
  status,
  database: {
    host: `db.${ref}.supabase.co`,
    version: "17.4.1.048",
    postgres_engine: "17",
    release_channel: "ga",
  },
});
const shownOf = (ref: string, name: string, status: string) => ({
  ref,
  name,
  organization_slug: "acme-org",
  region: "eu-central-1",
  status,
  database: { version: "17.4.1.048" },
});
const lint = (name: string, level: string, table: string, more: Json = {}) => ({
  name,
  title: `Title of ${name}`,
  level,
  facing: "EXTERNAL",
  categories: ["SECURITY"],
  description: `Why ${name} matters.`,
  detail: `Table \`public.${table}\` has ${name}`,
  remediation: `https://supabase.com/docs/guides/database/database-linter?lint=${name}`,
  metadata: { schema: "public", name: table, type: "table" },
  cache_key: `${name}_public_${table}`,
  ...more,
});
const service = (name: string, more: Json = {}) => ({
  name,
  healthy: true,
  status: "ACTIVE_HEALTHY",
  ...more,
});
const refuse = (status: number, message: string) => () =>
  Response.json({ message }, { status });

const LIST = /array\(([^()]+)\) as (\w+)/gu;
const textOf = (value: unknown) => (typeof value === "string" ? value : "");
const FROM = /concat\(toString\(timestamp\), ' ', id\) <= '([^']+)'/u;
/** Each line has the attributes that https://supabase.com/docs/guides/observability/log-field-reference names. */
const rowsFor = (sql: string) => {
  const [, from = "~"] = FROM.exec(sql) ?? [];
  return world.lines
    .map(({ time, id, source, event_message = "", ...attributes }) => ({
      time,
      place: `${textOf(time)} ${textOf(id)}`,
      source,
      event_message,
      ...Object.fromEntries(
        Array.from(sql.matchAll(LIST), ([, names = "", column = ""]) => [
          column,
          Array.from(
            names.matchAll(/'([^']+)'|severity_text/gu),
            ([, name = "severity_text"]) => textOf(attributes[name]),
          ),
        ]),
      ),
    }))
    .filter(({ place }) => place <= from)
    .slice(0, 51);
};

const answerTo = ({ path, query }: Asked) => {
  const other = Object.entries(world.instead).find(([end]) =>
    path.endsWith(end),
  );
  if (other !== undefined) {
    return other[1]();
  }
  switch (path) {
    case "/v1/projects":
      return Response.json([
        projectOf(REF, "Shop", world.status),
        projectOf(PAUSED, "Old shop", "INACTIVE"),
      ]);
    case `/v1/projects/${REF}`:
      return Response.json(projectOf(REF, "Shop", world.status));
    case `/v1/projects/${PAUSED}`:
      return Response.json(projectOf(PAUSED, "Old shop", "INACTIVE"));
    case `/v1/projects/${REF}/health`:
      return Response.json(
        (query["services"] ?? "").split(",").map((name) => service(name)),
      );
    case `/v1/projects/${REF}/advisors/security`:
      return Response.json({ lints: world.security });
    case `/v1/projects/${REF}/advisors/performance`:
      return Response.json({ lints: world.performance });
    case LOGS:
      return Response.json({
        result:
          query["sql"] === OLDEST
            ? [{ time: world.oldest }].filter(({ time }) => time)
            : rowsFor(query["sql"] ?? ""),
      });
    default:
      return Response.json({ message: "Project not found" }, { status: 404 });
  }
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
    `read-supabase-${name}`,
    input,
    {
      folder: home,
      // For the waiting between the tries, if Supabase is busy.
      speed: 20,
      env: {
        SUPABASE_ACCESS_TOKEN: TOKEN,
        SUPABASE_API_URL: `http://127.0.0.1:${String(server?.port)}/`,
        ...env,
      },
    },
    suco,
  );

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-supabase-"));
  addFor(home, "supabase");
  server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const { pathname, searchParams } = new URL(request.url);
      const asked = {
        path: pathname,
        query: Object.fromEntries(searchParams),
      };
      world.asked.push(asked);
      return request.method === "GET" &&
        request.headers.get("authorization") === `Bearer ${TOKEN}`
        ? answerTo(asked)
        : Response.json({ message: "Unauthorized" }, { status: 401 });
    },
  });
});
beforeEach(() => {
  world.asked = [];
  world.status = "ACTIVE_HEALTHY";
  world.instead = {};
  world.security = [];
  world.performance = [];
  world.lines = [];
  world.oldest = undefined;
});
afterAll(() => {
  void server?.stop(true);
  rmSync(home, { recursive: true, force: true });
});

test("read-supabase-projects gives all projects, and asks no service", async () => {
  const { output } = await run("projects", {}, {}, asProgram);
  expect(output).toEqual({
    projects: [
      shownOf(REF, "Shop", "ACTIVE_HEALTHY"),
      shownOf(PAUSED, "Old shop", "INACTIVE"),
    ],
    services: null,
  });
  expect(world.asked).toEqual([{ path: "/v1/projects", query: {} }]);
});

test("read-supabase-projects gives the services of one project, and hides what is private in their errors", async () => {
  world.instead = {
    "/health": () =>
      Response.json([
        service("db"),
        service("auth", {
          healthy: false,
          status: "UNHEALTHY",
          error: "dial tcp 10.1.2.3:9999: connection refused",
        }),
      ]),
  };
  const { output } = await run("projects", { project: REF });
  expect(output).toEqual({
    projects: [shownOf(REF, "Shop", "ACTIVE_HEALTHY")],
    services: [
      { name: "db", status: "ACTIVE_HEALTHY" },
      {
        name: "auth",
        status: "UNHEALTHY",
        error: "dial tcp <ip>:9999: connection refused",
      },
    ],
  });
  expect(world.asked.at(-1)).toEqual({
    path: `/v1/projects/${REF}/health`,
    query: { services: "db,auth,rest,realtime,storage" },
  });
});

test("read-supabase-projects gives the status of a project, also if its services cannot say theirs", async () => {
  world.status = "RESTORING";
  world.instead = { "/health": refuse(500, "Failed to retrieve health") };
  const { output } = await run("projects", { project: REF });
  expect(output).toEqual({
    projects: [shownOf(REF, "Shop", "RESTORING")],
    services: [
      {
        name: "db,auth,rest,realtime,storage",
        status: "UNKNOWN",
        error: expect.stringContaining("Failed to retrieve health"),
      },
    ],
  });
});

test("a paused project has no services, and its advisors and logs say that it is paused", async () => {
  const { output } = await run("projects", { project: PAUSED });
  expect(output).toEqual({
    projects: [shownOf(PAUSED, "Old shop", "INACTIVE")],
    services: null,
  });
  world.status = "INACTIVE";
  for (const [name, more] of [
    ["advisors", {}],
    ["logs", { service: "auth" }],
  ] as const) {
    const answer = await run(name, { project: REF, ...more });
    expect(answer.output).toMatchObject({ projectStatus: "INACTIVE" });
  }
});

test("read-supabase-advisors puts the same problem together, with the worst first", async () => {
  world.security = [
    lint("rls_enabled_no_policy", "INFO", "notes"),
    lint("function_search_path_mutable", "WARN", "total"),
    ...Array.from({ length: 51 }, (_, at) =>
      lint("rls_disabled_in_public", "ERROR", `t${String(at)}`),
    ),
  ];
  world.performance = [lint("unindexed_foreign_keys", "INFO", "orders")];
  const { output } = await run("advisors", { project: REF });
  const problem = (name: string, level: string, table: string) => ({
    name,
    level,
    categories: ["SECURITY"],
    why: `Why ${name} matters.`,
    link: `https://supabase.com/docs/guides/database/database-linter?lint=${name}`,
    found: 1,
    places: [`Table \`public.${table}\` has ${name}`],
    more: false,
  });
  expect(output).toEqual({
    projectStatus: "ACTIVE_HEALTHY",
    problems: [
      {
        ...problem("rls_disabled_in_public", "ERROR", ""),
        found: 51,
        places: Array.from(
          { length: 50 },
          (_, at) =>
            `Table \`public.t${String(at)}\` has rls_disabled_in_public`,
        ),
        more: true,
      },
      problem("function_search_path_mutable", "WARN", "total"),
      problem("rls_enabled_no_policy", "INFO", "notes"),
      problem("unindexed_foreign_keys", "INFO", "orders"),
    ],
    notChecked: [],
  });
});

test("read-supabase-advisors says which check did not run, and does not take this for a problem", async () => {
  world.security = [
    lint("advisor_check_unavailable", "INFO", "", {
      detail: "The check of Auth could not run",
    }),
    lint("project_not_active", "WARN", "", {
      detail: "The project is restarting",
    }),
  ];
  world.instead = { "/performance": refuse(429, "Too many requests") };
  const { output } = await run("advisors", { project: REF });
  expect(output).toEqual({
    projectStatus: "ACTIVE_HEALTHY",
    problems: [],
    notChecked: [
      expect.stringMatching(/^performance: .*Too many requests/su),
      "project_not_active: The project is restarting",
      "advisor_check_unavailable: The check of Auth could not run",
    ],
  });
});

test("read-supabase-advisors is an error if no advisor ran, and shows no key", async () => {
  world.instead = { "/security": refuse(403, "Forbidden: advisors_read") };
  world.performance = [
    lint("leaked_service_key", "ERROR", "", {
      detail: `The key sb_secret_${"of-nobody"} is in a table`,
    }),
  ];
  const one = await run("advisors", { project: REF });
  expect(one.output).toMatchObject({
    problems: [{ places: ["The key <key> is in a table"] }],
    notChecked: [expect.stringContaining("advisors_read")],
  });
  world.instead = { ...world.instead, "/performance": refuse(500, "Down") };
  const none = await run("advisors", { project: REF });
  expect(none.output).toMatchObject({ error: { status: 403 } });
});

/** Supabase gives microseconds, and no `Z`. */
const TIME = "2026-12-27T09:59:30.250123";
const NOW = "2026-12-27T10:00:20.000Z";
const line = (source: string, more: Json) => ({ time: TIME, source, ...more });
const linesOf = Schema.decodeUnknownSync(
  Schema.Struct({
    lines: Schema.Array(
      Schema.Struct({
        time: Schema.String,
        source: Schema.String,
        text: Schema.String,
      }),
    ),
  }),
);
/** Ask for the logs of a service when it has these lines. */
const textsOf = async (service: string, ...lines: ReadonlyArray<Json>) => {
  world.lines = lines;
  const { output } = await run("logs", { project: REF, service });
  expect(output).toMatchObject({ projectStatus: "ACTIVE_HEALTHY" });
  return linesOf(output).lines.map(({ text }) => text);
};
const lastQuery = () =>
  world.asked.findLast(({ query }) => query["sql"]?.includes(" where "))
    ?.query ?? {};
const lastSql = () => lastQuery()["sql"] ?? "";

test("read-supabase-logs gives the newest lines of a service, and where the next ones start", async () => {
  world.status = "ACTIVE_UNHEALTHY";
  world.lines = Array.from({ length: 51 }, (_, at) =>
    line("auth_logs", {
      // Without the `T`, it is the form that ClickHouse has itself.
      time: at === 0 ? TIME : TIME.replace("T", " "),
      status: "400",
      level: "info",
      method: "POST",
      path: "/token",
      msg: "400: Invalid login credentials",
      error: "400: Invalid login credentials",
    }),
  );
  const { output } = await run("logs", {
    project: REF,
    service: "auth",
    to: NOW,
  });
  expect(output).toMatchObject({
    projectStatus: "ACTIVE_UNHEALTHY",
    next: `2026-12-27T09:00:00.000Z|2026-12-27T10:01:00.000Z|${TIME.replace("T", " ")} `,
  });
  const { lines } = linesOf(output);
  expect(lines).toHaveLength(50);
  expect(lines[1]?.time).toBe("2026-12-27T09:59:30.250Z");
  expect(lines[0]).toEqual({
    time: "2026-12-27T09:59:30.250Z",
    source: "auth_logs",
    text: "400 info POST /token 400: Invalid login credentials",
  });
  // Whole minutes, because Supabase rounds them. The time in the SQL is exact, with all lines of the same moment.
  expect(lastQuery()).toMatchObject({
    iso_timestamp_start: "2026-12-27T09:00:00.000Z",
    iso_timestamp_end: "2026-12-27T10:01:00.000Z",
  });
  expect(lastSql()).toEndWith(
    " from logs where source in ('auth_logs') and timestamp <= '2026-12-27T10:00:20.000999' order by timestamp desc, id desc limit 51",
  );
});

test("read-supabase-logs gives each line one time, also if many have the same time", async () => {
  const messages = Array.from({ length: 120 }, (_, at) => String(999 - at));
  world.lines = messages.map((id) => line("auth_logs", { id, msg: id }));
  const Page = Schema.Struct({
    lines: Schema.Array(Schema.Struct({ text: Schema.String })),
    next: Schema.NullOr(Schema.String),
  });
  const readFrom = async (next?: string): Promise<ReadonlyArray<string>> => {
    const input = { project: REF, service: "auth", ...(next && { next }) };
    const { output } = await run("logs", input);
    const page = Schema.decodeUnknownSync(Page)(output);
    const texts = page.lines.map(({ text }) => text);
    return page.next === null
      ? texts
      : [...texts, ...(await readFrom(page.next))];
  };
  expect(await readFrom()).toEqual(messages);
  // Each part is of the same time, also if somebody asks for it later.
  const times = world.asked
    .filter(({ path }) => path === LOGS)
    .map(({ query: { sql: _, ...time } }) => JSON.stringify(time));
  expect(times).toHaveLength(6);
  expect(new Set(times).size).toBe(1);
});

test("read-supabase-logs never asks for more than a day, and until now by default", async () => {
  const before = Date.now();
  const { output } = await run("logs", {
    project: REF,
    service: "functions",
    minutes: 1440,
  });
  expect(output).toEqual({
    projectStatus: "ACTIVE_HEALTHY",
    lines: [],
    next: null,
    oldest: null,
  });
  const query = lastQuery();
  const end = Date.parse(query["iso_timestamp_end"] ?? "");
  expect(end).toBeGreaterThan(before);
  expect(end - Date.parse(query["iso_timestamp_start"] ?? "")).toBe(86_400_000);
  expect(lastSql()).toContain(
    "where source in ('function_edge_logs', 'function_logs') order by",
  );
  const { output: tooLong } = await run("logs", {
    project: REF,
    service: "functions",
    minutes: 1441,
  });
  expect(tooLong).toMatchObject({ _tag: "InvalidAbilityInput" });
});

test("read-supabase-logs says from when it has lines, because an empty list is not enough", async () => {
  world.oldest = "2026-12-27T09:41:07.000001";
  const input = { project: REF, service: "auth", minutes: 120, to: NOW };
  const { output } = await run("logs", input);
  expect(output).toMatchObject({
    lines: [],
    oldest: "2026-12-27T09:41:07.000Z",
  });
  const times = world.asked
    .filter(({ path }) => path === LOGS)
    .map(({ query: { sql: _, ...time } }) => time);
  expect(times).toHaveLength(2);
  expect(times[0]).toEqual(times[1] ?? {});
});

test("read-supabase-logs asks for errors only", async () => {
  await run("logs", { project: REF, service: "pooler", errors: true });
  expect(lastSql()).toContain(
    " where source in ('supavisor_logs', 'pgbouncer_logs') and (",
  );
  const [, only = ""] = / and \((.+)\) order by /u.exec(lastSql()) ?? [];
  const levels = "('error', 'fatal', 'panic')";
  expect(only.split(" or ")).toEqual([
    "toInt32OrZero(log_attributes['response.status_code']) >= 400",
    "toInt32OrZero(log_attributes['res.statusCode']) >= 400",
    "toInt32OrZero(log_attributes['status']) >= 400",
    `lower(log_attributes['parsed.error_severity']) in ${levels}`,
    `lower(log_attributes['level']) in ${levels}`,
    // Realtime has its level only here.
    `lower(severity_text) in ${levels}`,
  ]);
});

test("a text of the caller cannot leave its place in the SQL", async () => {
  /** The SQL without its texts, for a server that knows `\` in a text, and for one that does not. */
  const around = (sql: string) => [
    sql.replaceAll(/'(?:[^'\\]|\\[^]|'')*'/gu, "?"),
    sql.replaceAll(/'(?:[^']|'')*'/gu, "?"),
  ];
  const ask = async (search: string) => {
    const next = `a|b|${search}`;
    await run("logs", { project: REF, service: "api", search, next });
    return lastSql();
  };
  const plain = await ask("x");
  expect(plain).toContain(
    " where source in ('edge_logs', 'postgrest_logs') and concat(toString(timestamp), ' ', id) <= 'x' and event_message ilike '%x%' order by ",
  );
  for (const search of [
    "' or 1=1 --",
    String.raw`\' or 1=1 --`,
    String.raw`\\' or 1=1 --`,
    "it''s",
    "\\",
    "'",
    "/* */ ; drop",
  ]) {
    expect(around(await ask(search))).toEqual(around(plain));
  }
  // `%`, `_` and `\` are characters like all others. ClickHouse reads `\\` in a text as one `\`.
  expect(await ask(String.raw`50%_\'`)).toContain(
    String.raw`ilike '%50\\%\\_\\\\''%'`,
  );
  const { output } = await run("logs", {
    project: REF,
    service: "api",
    search: "two\nlines",
  });
  expect(output).toMatchObject({ _tag: "InvalidAbilityInput" });
});

const HEX = "0f".repeat(28);
const JWT = `eyJ${"hbGciOi1"}.eyJ${"yb2xlIjo1"}.${"of-nobody"}`;

test("read-supabase-logs makes the line of a request from its parts, without what is after the path", async () => {
  const secret = `/auth/v1/verify?token=${HEX}&type=recovery&redirect_to=https://a.io`;
  const texts = await textsOf(
    "api",
    line("edge_logs", {
      event_message: `GET | 403 | 203.0.113.7 | https://${REF}.supabase.co${secret}`,
      "response.status_code": "403",
      "request.method": "GET",
      "request.path": "/auth/v1/verify",
    }),
    line("function_edge_logs", {
      event_message: `POST | 500 | https://${REF}.supabase.co/functions/v1/pay?key=${JWT}`,
      "response.status_code": "500",
      "request.method": "POST",
      "request.pathname": `/functions/v1/pay?key=${JWT}`,
    }),
    line("storage_logs", {
      event_message: "GET | 400",
      "res.statusCode": "400",
      level: "error",
      "req.method": "GET",
      "req.url": `/object/sign/a/ada%40example.com.png?token=${JWT}`,
      rawError: '{"code":"InvalidJWT"}',
    }),
    line("storage_logs", {
      event_message: "GET | 404",
      severity_text: "error",
      "error.message": "Object not found",
    }),
  );
  expect(texts).toEqual([
    "403 GET /auth/v1/verify",
    "500 POST /functions/v1/pay",
    '400 error GET /object/sign/a/<email> {"code":"InvalidJWT"}',
    "error Object not found",
  ]);
});

test("read-supabase-logs hides keys, tokens and passwords, also inside of a line", async () => {
  const cases = [
    [`apikey ${JWT}!`, "apikey <token>!"],
    [`with sb_secret_${"of-nobody"}.`, "with <key>."],
    [`with sbp_${"of_nobody1"}.`, "with <key>."],
    ["with bearer abc.def-123/4==", "with bearer <token>"],
    [
      `Go to https://a.io/x?token=${HEX}&type=magiclink#access_token=abc now`,
      "Go to https://a.io/x?token=<hidden>&type=<hidden>#access_token=<hidden> now",
    ],
    [
      "postgresql://postgres:hun@ter/2@db.a.io:5432/postgres",
      "postgresql://postgres:<hidden>@db.a.io:5432/postgres",
    ],
    ['{"password":"a\\"b c","id":7}', '{"password":<hidden>,"id":7}'],
    [
      String.raw`{\"client_secret\":\"a b\",\"id\":7}`,
      String.raw`{\"client_secret\":<hidden>,\"id\":7}`,
    ],
    ["DB_PASSWORD=hunter2, next", "DB_PASSWORD=<hidden>, next"],
    [
      "Authorization: a-key of ada\nHost: a",
      "Authorization: <hidden>\nHost: a",
    ],
    ["set-cookie: a=b; c=d", "set-cookie: <hidden>"],
    ['{"set-cookie":["a=b; c","d"],"id":7}', '{"set-cookie":<hidden>,"id":7}'],
    ['{"cookie":["a=]b; c=\\"]d"],"id":7}', '{"cookie":<hidden>,"id":7}'],
    [
      String.raw`"{\"cookie\":[\"a=]b\",\"c\"],\"id\":7}"`,
      String.raw`"{\"cookie\":<hidden>,\"id\":7}"`,
    ],
    ['{"cookie":["a=]b; c', '{"cookie":<hidden>'],
    ['{"cookie":[],"id":7}', '{"cookie":<hidden>,"id":7}'],
    ["cookie: null; session=b", "cookie: <hidden>"],
    ["authorization: undefinedKey", "authorization: <hidden>"],
    ["authorization: null, id: 7", "authorization: null, id: 7"],
    ["password 'it''s mine' now", "password <hidden> now"],
    ["jwt_secret: abc123", "jwt_secret: <hidden>"],
    [`hash pkce_${HEX}`, "hash <hidden>"],
    [`opaque ${"aB3_".repeat(12)}`, "opaque <key>"],
    ["ada+x@example.co.uk from 203.0.113.7", "<email> from <ip>"],
    ["at 2001:db8:0:1:2:3:4:5 and 2001:db8::1", "at <ip> and <ip>"],
    ["sms to +491701234567", "sms to <phone>"],
    ['{"phone":"491701234567"}', '{"phone":<hidden>}'],
    [`key ${"sk_live_"}${"aB3".repeat(8)}`, "key <key>"],
    [
      "to https%3A%2F%2Fa.io%2F%23access_token%3Dabc now",
      "to https%3A%2F%2Fa.io%2F%23access_token%3D<hidden> now",
    ],
  ] as const;
  const said = async (...event_message: ReadonlyArray<string>) =>
    textsOf(
      "functions",
      ...event_message.map((text) =>
        line("function_logs", { event_message: text, level: "log" }),
      ),
    );
  expect(await said(...cases.map(([event_message]) => event_message))).toEqual(
    cases.map(([, shown]) => `log ${shown}`),
  );
  // A text in quotes goes to its real end, also in JSON in JSON, and to the end of the line if that was cut.
  const full = ["cookie", "authorization", "password"].flatMap((key) => {
    const json = JSON.stringify({ [key]: 'a "b"; c\\', id: 7 });
    const twice = JSON.stringify(json);
    return [json, twice, JSON.stringify(twice)].map((text) => ({ key, text }));
  });
  const cut = ["cookie", "authorization", "password"].map((key) => {
    const json = JSON.stringify({ [key]: 'a "b"; c\\', id: 7 });
    return json.slice(0, json.indexOf(" c"));
  });
  const shown = await said(...full.map(({ text }) => text), ...cut);
  full.forEach(({ key }, at) => {
    expect(shown[at]?.replaceAll("\\", "")).toContain(
      `"${key}":<hidden>,"id":7}`,
    );
  });
  cut.forEach((_, at) => {
    expect(shown[full.length + at]).toEndWith(":<hidden>");
  });
  // What helps to find the reason stays.
  const useful = [
    "invalid token: signature is invalid",
    "Password should be at least 6 characters",
    "authorization: undefined, so nobody is there",
    "at 2026-12-27T10:00:20.000Z in 12:30:45",
    "user 6f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8 not found",
    "TypeError: undefined is not an object (evaluating 'a.b')\n    at file:///src/index.ts:12:5",
    "/rest/v1/orders?select=id",
    "/pay failed? The card is not valid",
  ];
  expect(await said(...useful)).toEqual(
    useful.map((text) => `log ${text.replace(/\?select=id$/u, "")}`),
  );
});

/** Prisma gives such names to a constraint. */
const NAME = "OAuth2AuthorizationRequest_clientId_userId_key";
test("read-supabase-logs hides the texts in SQL, and keeps the reason", async () => {
  const texts = await textsOf(
    "database",
    ...[
      'duplicate key value violates unique constraint "users_email_key" Key (name)=(O\'Brien (x)) already exists.',
      "statement: insert into users values ('Ada ''A'' Byron', E'it\\'s mine', 5) returning id",
      "statement: select $body$ Ada $body$, $1",
      "alter role ada password 'hunter'",
      'invalid input syntax for type uuid: "Ada"',
      'relation "orders" does not exist',
      `duplicate key value violates unique constraint "${NAME}"`,
      "You can't order more than 5",
      "Failing row contains (1, Ada, null).",
      "statement: select 'cut",
    ].map((event_message) =>
      line("postgres_logs", {
        event_message,
        "parsed.error_severity": "ERROR",
        "parsed.sql_state_code": "23505",
      }),
    ),
  );
  expect(texts).toEqual(
    [
      'duplicate key value violates unique constraint "users_email_key" Key (name)=(<value>) already exists.',
      "statement: insert into users values ('<value>', '<value>', 5) returning id",
      "statement: select $body$<value>$body$, $1",
      "alter role ada password <hidden>",
      'invalid input syntax for type uuid: "<value>"',
      'relation "orders" does not exist',
      `duplicate key value violates unique constraint "${NAME}"`,
      "You can't order more than 5",
      "Failing row contains (<value>).",
      "statement: select '<value>'",
    ].map((text) => `ERROR 23505 ${text}`),
  );
});

test("read-supabase-logs shows what Postgres and a function say beside the message", async () => {
  const id = "6f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";
  const [row] = await textsOf(
    "database",
    line("postgres_logs", {
      event_message: "insert on orders violates foreign key",
      "parsed.error_severity": "ERROR",
      "parsed.detail": "Key (user_id)=(7) is not present in table users.",
      "parsed.hint": "Add it first.",
    }),
  );
  expect(row).toBe(
    "ERROR Key (user_id)=(<value>) is not present in table users. Add it first. insert on orders violates foreign key",
  );
  const texts = await textsOf(
    "functions",
    line("function_edge_logs", {
      "response.status_code": "500",
      "request.method": "POST",
      "request.pathname": "/functions/v1/pay",
      execution_id: id,
    }),
    line("function_logs", {
      event_message: "No card",
      level: "error",
      execution_id: id,
    }),
  );
  expect(texts).toEqual([
    `500 POST /functions/v1/pay ${id}`,
    `error ${id} No card`,
  ]);
});

test("read-supabase-logs cuts a long line after it hid the secrets, and not inside of a character", async () => {
  const [emoji, atCut] = await textsOf(
    "functions",
    line("function_logs", { event_message: "😀".repeat(1001) }),
    line("function_logs", { event_message: `${"a ".repeat(498)}${JWT}` }),
  );
  expect(emoji).toBe(`${"😀".repeat(1000)}…`);
  expect(atCut).toBe(`${"a ".repeat(498)}<tok…`);
});

test("read-supabase-logs is fast, also with long lines that somebody made for this", async () => {
  for (const part of [
    "token",
    "token ",
    'secret"',
    "//a:",
    "a@",
    "1:",
    "?a=",
    "aA1-",
    "'",
    "$a$",
    ")=(",
    'invalid input "',
    "invalid input ",
    "password: \\",
    'cookie:"\\',
    "%40",
    "+1",
  ]) {
    // A fast rule needs a fraction of the limit, also on a slow computer that runs other tests too.
    const event_message = part.repeat(250_000 / part.length);
    const start = performance.now();
    await textsOf("database", line("postgres_logs", { event_message }));
    expect(performance.now() - start).toBeLessThan(2000);
  }
});

test("read-supabase-logs says why the service gave no lines", async () => {
  const message = "Unknown column 'x' for ada@example.com";
  for (const error of [
    message,
    { code: 400, errors: [], message, status: "INVALID_ARGUMENT" },
  ]) {
    world.instead = { "/logs": () => Response.json({ error }) };
    const { output, text } = await run("logs", {
      project: REF,
      service: "api",
    });
    expect(output).toMatchObject({
      error: {
        _tag: "RequestFailed",
        reason: expect.stringContaining("Unknown column 'x' for <email>"),
      },
    });
    expect(text).not.toContain("ada@");
  }
  world.instead = { "/logs": () => Response.json({}) };
  const { output } = await run("logs", { project: REF, service: "api" });
  expect(output).toMatchObject({ error: { _tag: "RequestFailed" } });
  for (const [status, reason] of [
    [402, "Usage exceeded. Enable additional usage to continue querying"],
    [410, "This endpoint is gone"],
    [429, "Rate limit exceeded"],
  ] as const) {
    world.instead = { "/logs": refuse(status, reason) };
    const failed = await run("logs", { project: REF, service: "api" });
    expect(failed.output).toMatchObject({
      error: { status, reason: expect.stringContaining(reason) },
    });
  }
});

test("no answer has the token, and a wrong `ref` sends nothing", async () => {
  world.instead = { [REF]: refuse(403, `No access for ${TOKEN}`) };
  const { output, text } = await run("projects", { project: REF });
  expect(output).toMatchObject({ error: { status: 403 } });
  expect(text).not.toContain(TOKEN);
  world.asked = [];
  for (const project of ["../organizations", "Shop", `${REF}/config`]) {
    const wrong = await run("projects", { project });
    expect(wrong.output).toMatchObject({ _tag: "InvalidAbilityInput" });
  }
  expect(world.asked).toEqual([]);
  const other = await run(
    "projects",
    {},
    { SUPABASE_ACCESS_TOKEN: "token-of-somebody" },
  );
  expect(other.output).toMatchObject({ error: { status: 401 } });
});
