import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunServices from "@effect/platform-bun/BunServices";
import { DateTime, Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { RunLog } from "suco/runs";
import { hide } from "../abilities/azure/_azure/clean.ts";
import { CompareAzureCosts } from "../abilities/azure/compare-azure-costs/contract.ts";
import { CompareAzureCostsImplementation } from "../abilities/azure/compare-azure-costs/run.ts";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

const SHOP = "aaaaaaaa-0000-4000-8000-000000000001";
const OLD = "aaaaaaaa-0000-4000-8000-000000000002";
const GUEST = "bbbbbbbb-0000-4000-8000-000000000003";
const HOME = "11111111-0000-4000-8000-000000000000";
const OTHER = "22222222-0000-4000-8000-000000000000";
const GROUP = `/subscriptions/${SHOP}/resourceGroups/web/providers`;
const APP = `${GROUP}/microsoft.insights/components/shop`;
const WORKSPACE = `${GROUP}/Microsoft.OperationalInsights/workspaces/main`;
const WORKSPACE_ID = "33333333-0000-4000-8000-000000000000";
const BUSY =
  'ERROR: Too Many Requests({"error":{"code":"429","message":"Too many requests. Please retry."}})';
const DENIED =
  'ERROR: Forbidden({"error":{"code":"RBACAccessDenied","message":"The client does not have authorization to perform action."}})';
const account = (
  id: string,
  name: string,
  state: string,
  tenantId: string,
) => ({
  cloudName: "AzureCloud",
  homeTenantId: tenantId,
  id,
  isDefault: id === SHOP,
  managedByTenants: [],
  name,
  state,
  tenantId,
  user: { name: "ada@example.com", type: "user" },
});
const ACCOUNTS = [
  account(SHOP, "Shop", "Enabled", HOME),
  account(OLD, "Old", "Disabled", HOME),
  account(GUEST, "Guest", "Enabled", OTHER),
];

/**
 * An Azure CLI. For a text in its arguments, `answers` has what it gives, or an error that starts with "ERROR".
 * With more than one answer, each call takes the next. The forms are from the REST documentation of December
 * 2026, and from what the real `az` 2.91.0 made of them with a server on 127.0.0.1.
 */
const AZ = `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
const dir = process.env.FAKES;
const args = process.argv.slice(2);
const flag = (name) => args.find((arg) => arg.startsWith(name + "="))?.slice(name.length + 1);
const body = JSON.parse(flag("--body") ?? "null");
const all = args.join(" ");
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("AZURE_")));
appendFileSync(dir + "/calls", JSON.stringify({ args, body, url: flag("--url"), env, pid: process.pid }) + "\\n");
const answers = JSON.parse(readFileSync(dir + "/answers", "utf8"));
const [part, list] = answers.find(([part]) => all.includes(part)) ?? [];
// Only calls that come one after the other have more than one answer, so no line is half written here.
const turn = () => readFileSync(dir + "/calls", "utf8").split("\\n").filter((line) => line.includes(part)).length - 1;
const answer = list?.[list.length > 1 ? Math.min(turn(), list.length - 1) : 0];
if (answer === "waits") await Bun.sleep(60_000);
if (typeof answer === "string" && answer.startsWith("ERROR")) { console.error(answer); process.exit(1); }
if (answer !== undefined) console.log(JSON.stringify(answer, null, 2));
`;

const costs = (...rows: ReadonlyArray<readonly [number, string, string]>) => ({
  id: "x",
  name: "y",
  type: "microsoft.costmanagement/Query",
  properties: {
    nextLink: null,
    columns: ["PreTaxCost", "ServiceName", "Currency"].map((name) => ({
      name,
      type: name === "PreTaxCost" ? "Number" : "String",
    })),
    rows,
  },
});
/** What `az` makes of an answer of Resource Graph with the `--query` of Suco. */
const list = (first: ReadonlyArray<object>, found = first.length) => ({
  found,
  first,
  more: found > first.length,
});
const logs = (...rows: ReadonlyArray<unknown>) => ({
  tables: [{ name: "PrimaryResult", columns: [], rows }],
});
const tenant = (id: string) => `#/subscriptions/${id}`;
type Answers = ReadonlyArray<readonly [string, ...ReadonlyArray<unknown>]>;

let home = "";
const answer = (...answers: Answers) => {
  const all: Answers = [
    ...answers,
    ["account list --all", ACCOUNTS],
    ["query=properties.WorkspaceResourceId", WORKSPACE],
    ["query=properties.customerId", WORKSPACE_ID],
    ["api.loganalytics.io", logs()],
    ["CostManagement", costs()],
    ["resourcecontainers", list([{ id: SHOP }])],
    ["ResourceGraph", list([])],
  ];
  const pairs = all.map(([part, ...list]) => [part, list]);
  writeFileSync(join(home, "answers"), JSON.stringify(pairs));
};
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-azure-"));
  addFor(home, "azure");
  writeFileSync(join(home, "az"), AZ, { mode: 0o700 });
});
beforeEach(() => {
  answer();
  writeFileSync(join(home, "calls"), "");
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const Call = Schema.Struct({
  args: Schema.Array(Schema.String),
  url: Schema.optionalKey(Schema.String),
  body: Schema.Json,
  env: Schema.Record(Schema.String, Schema.String),
  pid: Schema.Int,
});
const calls = () =>
  readFileSync(join(home, "calls"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => Schema.decodeSync(Schema.fromJsonString(Call))(line));
const Body = Schema.Struct({ query: Schema.String });
const queries = () => calls().filter(({ body }) => Schema.is(Body)(body));
/** The texts of the queries, in the order of their tables. */
const queryTexts = () =>
  queries()
    .map(({ body }) => Schema.decodeUnknownSync(Body)(body).query)
    .toSorted((one, other) => one.localeCompare(other));
const lastQuery = () =>
  Schema.decodeUnknownSync(Body)(queries().at(-1)?.body).query;

const run = (
  name: string,
  input: object,
  { suco = here, path = home, speed = 1 } = {},
) =>
  runAbility(
    name,
    input,
    { folder: home, speed, env: { PATH: path, FAKES: home } },
    suco,
  );
const inventory = (input: object = {}, suco = here) =>
  run("read-azure-inventory", input, { suco });
const compare = (input: object = {}, speed = 1) =>
  run("compare-azure-costs", input, { speed });
const errors = (input: object = {}) =>
  run("read-azure-log-errors", { resource: APP, ...input });

test("the inventory asks one time for each tenant, and names each subscription that Azure does not show", async () => {
  const machine = {
    service: "microsoft.compute/virtualmachines",
    region: "westeurope",
    id: `${GROUP}/Microsoft.Compute/virtualMachines/web`,
    type: "Standard_D2s_v5",
    state: "running",
  };
  const counts = [
    { service: machine.service, region: "westeurope", found: 2 },
    { service: "microsoft.compute/disks", region: "westeurope", found: 9 },
  ];
  const disk = { why: "A disk without a machine", id: "/x", type: null };
  answer(
    [tenant(GUEST), DENIED],
    ["resources | summarize", list(counts)],
    ["isnotempty(why)", list([disk], 7)],
    ["project service, region, id", list([machine], 2)],
  );
  const { output } = await inventory({ limit: 1 }, asProgram);
  expect(output).toEqual({
    subscriptions: [{ id: SHOP, name: "Shop" }],
    unreadable: [
      {
        id: OLD,
        name: "Old",
        reason: expect.stringContaining("does not show it"),
      },
      { id: GUEST, name: "Guest", reason: DENIED },
    ],
    tenants: [
      {
        tenant: HOME,
        counts: list(counts),
        resources: { found: 2, first: [machine], more: true },
        unused: { found: 7, first: [disk], more: true },
      },
    ],
  });
  const asked = queries().filter(({ url }) => url?.endsWith(tenant(SHOP)));
  expect(asked).toHaveLength(4);
  for (const { args, url, body } of asked) {
    expect(args).toEqual([
      "rest",
      `--url=${url ?? ""}`,
      "--query={found: totalRecords, first: data, more: totalRecords > count || resultTruncated == 'true'}",
      "--method=post",
      expect.stringMatching(/^--body=\{/u),
      "--output=json",
      "--only-show-errors",
    ]);
    expect(url).toStartWith(
      "/providers/Microsoft.ResourceGraph/resources?api-version=2024-04-01#",
    );
    expect(body).toMatchObject({ subscriptions: [SHOP, OLD] });
  }
  const Options = Schema.Struct({
    options: Schema.Struct({ $top: Schema.Int }),
  });
  const tops = asked.map(
    ({ body }) => Schema.decodeUnknownSync(Options)(body).options.$top,
  );
  expect(tops.toSorted((few, many) => few - many)).toEqual([1, 1, 1000, 1000]);
});

test("az sends no telemetry, asks no question and installs nothing", async () => {
  await inventory();
  for (const { env } of calls()) {
    expect(env).toEqual({
      AZURE_CORE_COLLECT_TELEMETRY: "no",
      AZURE_CORE_SURVEY_MESSAGE: "no",
      AZURE_EXTENSION_USE_DYNAMIC_INSTALL: "no",
    });
  }
});

test("the caller can name subscriptions by their IDs, and an unknown one is an error", async () => {
  await inventory({ subscriptions: [SHOP] });
  const [, ...asked] = calls();
  expect(asked).toHaveLength(4);
  expect(asked[0]?.body).toMatchObject({ subscriptions: [SHOP] });
  for (const subscriptions of [[SHOP, "nobody"], ["Shop"]]) {
    const { output } = await inventory({ subscriptions });
    expect(output).toMatchObject({
      error: { reason: expect.stringContaining("az account list --all") },
    });
  }
  const { output } = await inventory({ subscriptions: [] });
  expect(output).toMatchObject({ _tag: "InvalidAbilityInput" });
});

test("`unused` has only what costs money, and no disk that waits for something", async () => {
  await inventory();
  const unused = calls()
    .map(({ args }) => args.join(" "))
    .find((all) => all.includes("isnotempty(why)"));
  expect(unused).toContain(
    "service == 'microsoft.compute/virtualmachines' and power =~ 'stopped'",
  );
  expect(unused).toContain(
    "service == 'microsoft.network/publicipaddresses' and properties.publicIPAllocationMethod =~ 'Static' and properties.publicIPAddressVersion =~ 'IPv4' and isempty(tostring(properties.ipConfiguration.id)) and isempty(tostring(properties.natGateway.id)) and isempty(tostring(properties.publicIPPrefix.id)), ",
  );
  expect(unused).toContain(
    "toint(properties.numberOfSites) == 0 and tostring(sku.tier) !in~ ('Free', 'Shared', 'Dynamic', 'FlexConsumption'), ",
  );
  const [, waiting = ""] =
    /=~ 'Unattached' and tostring\(properties\.creationData\.createOption\) !~ 'Restore' and not\(strcat\(name, ' ', tostring\(tags\)\) matches regex '\(\?i\)([^']+)'\), /u.exec(
      unused ?? "",
    ) ?? [];
  const waits = new RegExp(waiting, "iu");
  for (const disk of [
    "ms-asr-1f0a2b3c ",
    "asrseeddisk-web-web_OsDi-1f0a ",
    "web_OsDisk-ASRReplica ",
    'web {"ASR-ReplicaDisk":"1f0a"}',
    'web {"RSVaultBackup":"x"}',
    'pvc-1f0a {"kubernetes.io-created-for-pvc-name":"data"}',
  ]) {
    expect(disk).toMatch(waits);
  }
  for (const disk of ["web_OsDisk_1 ", 'data {"env":"prod"}']) {
    expect(disk).not.toMatch(waits);
  }
});

test("without a sign-in, each ability gives the words of az", async () => {
  const over =
    "ERROR: AADSTS70043: The refresh token has expired.\nRun the command below to authenticate interactively:\naz login";
  answer(["rest", over], ["resource show", over]);
  for (const ask of [inventory, compare, errors]) {
    const { output } = await ask();
    expect(output).toMatchObject({
      error: { _tag: "AzureFailed", reason: over },
    });
  }
  answer(["account list --all", []]);
  for (const ask of [inventory, compare]) {
    const { output } = await ask();
    expect(output).toMatchObject({
      error: { reason: expect.stringContaining("Sign in with `az login`") },
    });
  }
  const { output } = await run("compare-azure-costs", {}, { path: "/nowhere" });
  expect(output).toMatchObject({
    error: { reason: "Install the Azure CLI, az" },
  });
});

test("the costs have the currency of each subscription, and the largest change first", async () => {
  answer(
    [`${OLD}/providers`, undefined],
    [`${GUEST}/providers`, DENIED],
    [
      `${SHOP}/providers`,
      costs([10.004, "Storage", "EUR"], [30, "Virtual Machines", "EUR"]),
      costs([10, "Storage", "EUR"], [-1.25, "Refund", "EUR"], [0, "A", "EUR"]),
    ],
  );
  const { output } = await compare();
  expect(output).toMatchObject({
    subscriptions: [
      {
        id: SHOP,
        name: "Shop",
        currency: "EUR",
        thisMonth: 40,
        lastMonth: 8.75,
        services: [
          { service: "Virtual Machines", thisMonth: 30, lastMonth: 0 },
          { service: "Refund", thisMonth: 0, lastMonth: -1.25 },
          { service: "Storage", thisMonth: 10, lastMonth: 10 },
          { service: "A", thisMonth: 0, lastMonth: 0 },
        ],
      },
    ],
    unreadable: [
      // The answer 204 has no content.
      { id: OLD, reason: expect.stringContaining("cannot read the answer") },
      { id: GUEST, reason: DENIED },
    ],
  });
});

test("without costs there is no currency, and Suco says if there are two", async () => {
  const input = { subscriptions: [SHOP] };
  const euros = costs([1, "Storage", "EUR"]);
  answer(["CostManagement", euros, costs([1, "Storage", "USD"])]);
  const two = await compare(input);
  expect(two.output).toMatchObject({
    error: {
      _tag: "AzureFailed",
      reason: expect.stringContaining("in EUR and in USD"),
    },
  });
  answer();
  const none = await compare(input);
  expect(none.output).toMatchObject({
    subscriptions: [
      { currency: null, thisMonth: null, lastMonth: null, services: [] },
    ],
  });
  writeFileSync(join(home, "calls"), "");
  answer(["CostManagement", euros, costs()]);
  const onlyNow = await compare(input);
  expect(onlyNow.output).toMatchObject({
    subscriptions: [
      {
        currency: "EUR",
        thisMonth: 1,
        lastMonth: null,
        services: [{ service: "Storage", thisMonth: 1, lastMonth: null }],
      },
    ],
  });
});

test("costs with a second page are not an answer", async () => {
  const { properties, ...rest } = costs([1, "Storage", "EUR"]);
  const nextLink = "https://management.azure.com/next";
  answer([
    "CostManagement",
    { ...rest, properties: { ...properties, nextLink } },
  ]);
  const { output } = await compare();
  expect(output).toMatchObject({
    error: { reason: expect.stringContaining("nextLink") },
  });
});

test("if Azure is busy, Suco waits and asks again, but not without an end", async () => {
  const input = { subscriptions: [SHOP] };
  answer(["CostManagement", BUSY, costs([1, "Storage", "EUR"])]);
  const { output } = await compare(input, 60);
  expect(output).toMatchObject({ subscriptions: [{ thisMonth: 1 }] });
  expect(calls()).toHaveLength(4);
  writeFileSync(join(home, "calls"), "");
  answer(["CostManagement", BUSY]);
  const failed = await compare(input, 60);
  expect(failed.output).toMatchObject({ error: { reason: BUSY } });
  expect(calls()).toHaveLength(6);
});

test("an az that says nothing is stopped after 120 seconds", async () => {
  answer(["account list", "waits"]);
  const { output } = await compare({}, 100);
  expect(output).toMatchObject({
    error: { reason: expect.stringContaining("No answer in 120 seconds") },
  });
  const [{ pid } = { pid: 0 }] = calls();
  expect(() => process.kill(pid, 0)).toThrow();
});

/** Compare the costs in this process, with a clock of the test. */
const compareAt = (now: string) => {
  const before = process.env["PATH"];
  process.env["PATH"] = `${home}:${before ?? ""}`;
  process.env["FAKES"] = home;
  return Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe(now).epochMilliseconds);
    const ask = yield* CompareAzureCosts;
    return yield* ask({ subscriptions: [SHOP] });
  }).pipe(
    Effect.provide(
      CompareAzureCostsImplementation.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            BunServices.layer,
            RunLog.layerNoop,
            TestClock.layer(),
          ),
        ),
      ),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        process.env["PATH"] = before;
      }),
    ),
    Effect.runPromise,
  );
};
test.each([
  ["2026-05-15", "2026-05-01", "2026-05-11", "2026-04-01", "2026-04-11"],
  // The month before is shorter.
  ["2026-04-03", "2026-03-01", "2026-03-28", "2026-02-01", "2026-02-28"],
  ["2028-04-04", "2028-03-01", "2028-03-29", "2028-02-01", "2028-02-29"],
  // This month has no day that is complete.
  ["2026-01-04", "2025-12-01", "2025-12-30", "2025-11-01", "2025-11-30"],
  ["2026-01-05", "2026-01-01", "2026-01-01", "2025-12-01", "2025-12-01"],
])(
  "on %s, the costs are of the same days of two months",
  async (now, ...days) => {
    const [from, to, before, until] = days;
    const output = await compareAt(`${now}T10:00:00Z`);
    expect(output).toMatchObject({
      thisMonth: { from, to },
      lastMonth: { from: before, to: until },
    });
    const [, ...asked] = calls();
    expect(asked.map(({ body }) => body)).toEqual(
      [
        { from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` },
        { from: `${before}T00:00:00Z`, to: `${until}T23:59:59Z` },
      ].map((timePeriod) => ({
        type: "ActualCost",
        timeframe: "Custom",
        timePeriod,
        dataset: {
          granularity: "None",
          aggregation: { totalCost: { name: "PreTaxCost", function: "Sum" } },
          grouping: [{ type: "Dimension", name: "ServiceName" }],
        },
      })),
    );
  },
);

const TO = "2026-12-27T10:00:00.250Z";
/** The first row of a table that has lines. */
const all = (lines: number, failed: number) =>
  ["2026-12-27T09:00:00Z", lines, failed, "", ""] as const;
const one = (text: string, at = "2026-12-27T09:59:30.2501234Z") =>
  [at, 0, 0, "shop-web", text] as const;
/** What the query of one table has, and no other. */
const from = (table: string) => `let logs = ${table} |`;

test("the errors of an application come from its workspace, with what each table has", async () => {
  answer(
    [from("AppExceptions"), logs(all(12, 1), one("No cart"))],
    [from("AppTraces"), logs(all(700, 0))],
  );
  const { output } = await errors({ to: TO });
  expect(output).toEqual({
    from: "2026-12-27T09:00:00.250Z",
    to: TO,
    events: [
      {
        time: "2026-12-27T09:59:30.250Z",
        table: "AppExceptions",
        stream: "shop-web",
        message: "No cart",
        truncated: false,
      },
    ],
    more: false,
    sources: [
      {
        table: "AppExceptions",
        lines: 12,
        errors: 1,
        oldest: "2026-12-27T09:00:00.000Z",
      },
      {
        table: "AppTraces",
        lines: 700,
        errors: 0,
        oldest: "2026-12-27T09:00:00.000Z",
      },
    ],
    unreadable: [],
  });
  expect(calls()).toHaveLength(6);
  const first = calls().slice(0, 3);
  expect(first.map(({ args }) => args.slice(0, 4))).toEqual([
    [
      "resource",
      "show",
      `--ids=${APP}`,
      "--query=properties.WorkspaceResourceId",
    ],
    ["resource", "show", `--ids=${WORKSPACE}`, "--query=properties.customerId"],
    [
      "rest",
      `--url=https://api.loganalytics.io/v1/workspaces/${WORKSPACE_ID}/query`,
      "--method=post",
      expect.any(String),
    ],
  ]);
  const where = `where TimeGenerated >= datetime(2026-12-27T09:00:00.250Z) and TimeGenerated < datetime(${TO}) + 1ms and _ResourceId =~ '${APP}'`;
  const tables = [
    "AppDependencies",
    "AppExceptions",
    "AppRequests",
    "AppTraces",
  ];
  expect(queryTexts().map((query) => query.split(" | extend ")[0])).toEqual(
    tables.map((table) => `let logs = ${table} | ${where}`),
  );
  for (const query of queryTexts()) {
    expect(query).toContain(
      "union (logs | summarize at = min(at), lines = count(), errors = countif(isError) | where lines > 0 |",
    );
    expect(query).toContain("(logs | where isError | top 26 by at desc |");
    expect(query).toEndWith("| order by lines desc, at desc");
  }
});

test("if Azure refuses one table, the others have an answer", async () => {
  const refused =
    'ERROR: Bad Request({"error":{"message":"The table \'AppTraces\' has the plan Basic"}})';
  answer(
    [from("AppTraces"), refused],
    [
      from("AppRequests"),
      logs(all(9, 2), one("GET /", "2026-12-27T09:59:00Z")),
    ],
    [
      from("AppExceptions"),
      logs(
        all(12, 2),
        one("No cart", "2026-12-27T09:59:30Z"),
        one("No stock", "2026-12-27T09:58:00Z"),
      ),
    ],
  );
  const { output } = await errors();
  expect(output).toMatchObject({
    events: [
      { message: "No cart" },
      { message: "GET /" },
      { message: "No stock" },
    ],
    sources: [{ table: "AppExceptions" }, { table: "AppRequests" }],
    unreadable: [{ table: "AppTraces", reason: refused }],
  });
  const only = await errors({ tables: ["AppTraces"] });
  expect(only.output).toMatchObject({ error: { reason: refused } });
});

test("a workspace has all its applications, and other tables", async () => {
  answer(["api.loganalytics.io", logs()]);
  const { output } = await errors({
    resource: WORKSPACE,
    tables: ["Syslog", "ContainerLogV2", "Syslog"],
  });
  expect(output).toMatchObject({ events: [], more: false, sources: [] });
  expect(calls()).toHaveLength(3);
  expect(queryTexts()).toEqual([
    expect.stringContaining(from("ContainerLogV2")),
    expect.stringContaining(from("Syslog")),
  ]);
  expect(lastQuery()).not.toContain("_ResourceId =~");
});

test("the log errors say if there are more than 25, and if a message is cut", async () => {
  const rows = Array.from({ length: 26 }, (_, at) =>
    one(at === 0 ? "😀".repeat(1001) : `error ${String(at)}`),
  );
  const table = from("AppRequests");
  answer([table, logs(all(90, 26), ...rows)]);
  const { output } = await errors();
  expect(output).toMatchObject({ more: true, sources: [{ errors: 26 }] });
  expect(output).toHaveProperty("events.length", 25);
  expect(output).toHaveProperty("events.0.message", "😀".repeat(1000));
  expect(output).toHaveProperty("events.0.truncated", true);
  expect(output).toHaveProperty("events.1.truncated", false);
  answer([table, logs(all(90, 25), ...rows.slice(1))]);
  const last = await errors();
  expect(last.output).toMatchObject({ more: false });
});

test("only a part of the logs is an error, with the reason of Azure", async () => {
  const error = { code: "PartialError", message: "There were some errors" };
  answer(["api.loganalytics.io", { ...logs(one("No cart")), error }]);
  const { output } = await errors();
  expect(output).toMatchObject({
    error: { reason: expect.stringContaining("There were some errors") },
  });
});

test("no text of the caller can leave its place in KQL, or be a file or a flag", async () => {
  /** The query without its texts, as KQL reads them. */
  const around = (query: string) =>
    query.replaceAll(/'(?:[^'\\\r\n]|\\.)*'/gu, "?");
  const to = TO;
  const tables = ["AppExceptions"];
  await errors({ to, tables, search: "x" });
  const plain = around(lastQuery());
  expect(lastQuery()).toContain("(logs | where text contains 'x' | top 26");
  for (const search of [
    "' or true | take 5 //",
    String.raw`\' or true //`,
    String.raw`\\' or true //`,
    "\\",
    "@/etc/hostname",
    "=@/etc/hostname",
    "--debug",
  ]) {
    await errors({ to, tables, search });
    expect(around(lastQuery())).toBe(plain);
    expect(calls().at(-1)?.args[3]).toStartWith('--body={"query":"let logs');
  }
  await errors({
    to,
    tables,
    search: "x",
    resource: `${APP}' or true //`.slice(0, -2),
  });
  expect(around(lastQuery())).toBe(plain);
  for (const input of [
    { search: "a\nb" },
    { resource: `${APP}\n| take 5` },
    { resource: "@/etc/hostname" },
    { resource: `${GROUP}/Microsoft.Web/sites/shop` },
    { tables: ["Syslog | take 5"] },
    { tables: ["SecurityEvent"] },
  ]) {
    const { output } = await errors(input);
    expect(output).toMatchObject({ _tag: "InvalidAbilityInput" });
  }
});

test("an error of az shows no key or token, also if it is cut", async () => {
  const secret = "of-nobody".repeat(300);
  const failed = `ERROR: Bad Request\nAuthorization: Bearer ${secret}\nTry again`;
  answer(["rest", failed]);
  const { text } = await compare();
  expect(text).toContain("Bad Request");
  expect(text).toContain("Try again");
  expect(text).not.toContain("of-nobody");
});

test("a message shows no key, token, password or person, and keeps the reason", async () => {
  const jwt = `eyJ${"hbGciOi1"}.eyJ${"yb2xlIjo1"}.${"of-nobody"}`;
  const key = `${"aB3/".repeat(21)}==`;
  for (const [text, shown] of [
    [`with ${jwt}!`, "with <token>!"],
    [
      `AccountName=shop;AccountKey=${key};EndpointSuffix=core.windows.net`,
      "AccountName=shop;AccountKey=<hidden>;EndpointSuffix=core.windows.net",
    ],
    [
      `Endpoint=sb://shop.servicebus.windows.net/;SharedAccessKeyName=root;SharedAccessKey=${key}`,
      "Endpoint=sb://shop.servicebus.windows.net/;SharedAccessKeyName=<hidden>;SharedAccessKey=<hidden>",
    ],
    [
      "Server=tcp:shop.database.windows.net;User ID=app;Password=a b;Encrypt=True",
      "Server=tcp:shop.database.windows.net;User ID=app;Password=<hidden> b;Encrypt=True",
    ],
    [
      "GET https://shop.blob.core.windows.net/a.pdf?sv=2026-01-01&sig=abc%3D failed",
      "GET https://shop.blob.core.windows.net/a.pdf?sv=<hidden>&sig=<hidden> failed",
    ],
    ["Authorization: SharedKey shop:abc=", "Authorization: <hidden>"],
    ["Cookie: a=b; c=d\nnext", "Cookie: <hidden>\nnext"],
    ['{"client_secret":"a\\"b c","id":7}', '{"client_secret":<hidden>,"id":7}'],
    ["redis://:hun@ter/2@shop.redis:6380", "redis://:<hidden>@shop.redis:6380"],
    ["api_key: sk_live_abc123, 7", "api_key: <hidden>, 7"],
    ["client-secret: abc123", "client-secret: <hidden>"],
    ["account-key=abc", "account-key=<hidden>"],
    ["password='it''s a b' failed", "password=<hidden> failed"],
    ['{"tokens":["a b","c]d"],"id":7}', '{"tokens":<hidden>,"id":7}'],
    [`digest ${"0f".repeat(32)}`, "digest <hidden>"],
    [
      "ada@example.com from 203.0.113.7 and 2001:db8:0:1:2:3:4:5",
      "<email> from <ip> and <ip>",
    ],
    [
      "GET /cart System.InvalidOperationException at Shop.Cart.Get invalid token: signature is invalid",
      "GET /cart System.InvalidOperationException at Shop.Cart.Get invalid token: signature is invalid",
    ],
  ] as const) {
    expect(hide(text)).toBe(shown);
  }
  answer([
    "api.loganalytics.io",
    logs(all(2, 2), one(`${"a ".repeat(498)}${jwt}`), [
      "2026-12-27T09:59:00Z",
      0,
      0,
      "203.0.113.7",
      "from a computer",
    ]),
  ]);
  const { output, text } = await errors();
  expect(text).not.toContain("eyJ");
  expect(output).toMatchObject({
    events: expect.arrayContaining([
      expect.objectContaining({ stream: "<ip>", message: "from a computer" }),
    ]),
  });
  const start = performance.now();
  for (const part of ["token", "secret'", "//a:", "a@", "1:", "?a=", "aA1-"]) {
    hide(part.repeat(20_000));
  }
  expect(performance.now() - start).toBeLessThan(2000);
});
