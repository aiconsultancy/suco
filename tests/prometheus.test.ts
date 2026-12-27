import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const TOKEN = "prom-secret-token-12345";

const up = { job: "api", instance: "10.0.0.1:8080" };
const alert = (alertname: string, state: string) => ({
  labels: { alertname, severity: "critical", instance: "http://a/?key=n0body" },
  annotations: {},
  state,
  activeAt: "2026-01-01T00:05:00Z",
  value: "0e+00",
});
const rule = (name: string, more: object = {}) => ({
  name,
  type: "alerting",
  state: "inactive",
  health: "ok",
  alerts: [],
  ...more,
});
/** As Prometheus 3.17 gives them. */
const ANSWERS = {
  targets: {
    activeTargets: [
      {
        labels: up,
        scrapeUrl: "http://10.0.0.1:8080/metrics",
        health: "up",
        lastError: "",
      },
      {
        labels: { job: "worker", instance: "http://10.0.0.3/a?token=n0body" },
        scrapeUrl: "http://10.0.0.3:9090/metrics",
        health: "unknown",
        lastError: "",
      },
      {
        labels: { job: "db" },
        scrapeUrl: "http://10.0.0.2:9187/metrics?token=n0body",
        health: "down",
        lastError:
          'Get "http://10.0.0.2:9187/metrics?token=n0body": connection refused',
      },
    ],
    droppedTargets: [],
  },
  rules: {
    groups: [
      {
        name: "g",
        rules: [
          rule("Disk", {
            state: "pending",
            alerts: [alert("Disk", "pending")],
          }),
          rule("Broken", {
            health: "err",
            lastError: "found duplicate series, TOKEN=n0body",
          }),
        ],
      },
      {
        name: "h",
        rules: [
          rule("Api", { state: "firing", alerts: [alert("Api", "firing")] }),
          { name: "job:up", type: "recording", health: "ok" },
          {
            name: "job:errors",
            type: "recording",
            health: "err",
            lastError: "many-to-many matching",
          },
        ],
      },
    ],
  },
};

const world: {
  asked: Array<{ path: string; params: object; token: string | null }>;
  /** What it gives in place of its own answer. */
  answers: Readonly<Record<string, unknown>>;
  warnings: ReadonlyArray<string> | undefined;
  refusal: (() => Response) | undefined;
} = { asked: [], answers: {}, warnings: undefined, refusal: undefined };
beforeEach(() => {
  Object.assign(world, {
    asked: [],
    answers: ANSWERS,
    warnings: undefined,
    refusal: undefined,
  });
});

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) => {
    const { pathname, searchParams } = new URL(request.url);
    const path = pathname.replace("/api/v1/", "");
    world.asked.push({
      path,
      params: Object.fromEntries(searchParams),
      token: request.headers.get("authorization"),
    });
    const data = world.answers[path];
    if (data === undefined) {
      return new Response(`${path} is not allowed`, { status: 403 });
    }
    const { warnings } = world;
    return (
      world.refusal?.() ?? Response.json({ status: "success", data, warnings })
    );
  },
});
const PROMETHEUS_URL = `http://127.0.0.1:${String(server.port)}`;

const home = mkdtempSync(join(tmpdir(), "suco-prometheus-"));
beforeAll(() => {
  addFor(home, "prometheus");
});
afterAll(async () => {
  rmSync(home, { recursive: true, force: true });
  await server.stop(true);
});

const run = async (
  name: string,
  input: object,
  env: Readonly<Record<string, string>> = {},
) => {
  const child = Bun.spawn(
    [process.execPath, MAIN, "run", name, "--input", JSON.stringify(input)],
    {
      cwd: home,
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        SUCO_DATA: "memory",
        PROMETHEUS_URL,
        ...env,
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
  const output: unknown = JSON.parse(exitCode === 0 ? stdout : stderr);
  return output;
};
const ask = (input: object, env?: Readonly<Record<string, string>>) =>
  run("query-prometheus", { query: "up", ...input }, env);
const failure = (reason: string, more = {}) => ({
  error: {
    _tag: "RequestFailed",
    reason: expect.stringContaining(reason),
    ...more,
  },
});

test("a query for one moment gives one value of each series", async () => {
  const vector = (length: number) => ({
    resultType: "vector",
    result: Array.from({ length }, () => ({
      metric: up,
      value: [1_700_000_000.5, "1"],
    })),
  });
  const one = {
    labels: up,
    samples: [{ time: "2023-11-14T22:13:20.500Z", value: "1" }],
    thinned: false,
  };
  world.answers = { query: vector(1) };
  expect(await ask({ to: "2026-01-01T01:00:00+01:00" })).toEqual({
    series: [one],
    found: 1,
    more: false,
    warnings: [],
  });
  expect(world.asked).toEqual([
    {
      path: "query",
      params: { query: "up", time: "2026-01-01T00:00:00.000Z" },
      token: null,
    },
  ]);
  world.answers = { query: vector(53) };
  expect(await ask({})).toMatchObject({
    series: { length: 50 },
    found: 53,
    more: true,
  });
  world.answers = { query: { resultType: "scalar", result: [1.7e9, "+Inf"] } };
  expect(await ask({})).toMatchObject({
    series: [{ labels: {}, samples: [{ value: "+Inf" }] }],
  });
  // A part of the answer can be missing, for example with Thanos.
  world.answers = { query: vector(0) };
  world.warnings = ["a store did not answer"];
  expect(await ask({})).toEqual({
    series: [],
    found: 0,
    more: false,
    warnings: ["a store did not answer"],
  });
}, 60_000);

test("a native histogram is no number, and the error says what to ask for", async () => {
  const point = [
    1.7e9,
    { count: "60", sum: "120", buckets: [[1, "1", "2", "60"]] },
  ];
  for (const [path, resultType, key, input] of [
    ["query", "vector", { histogram: point }, {}],
    [
      "query_range",
      "matrix",
      { histograms: [point] },
      { from: "2026-01-01T00:00:00Z" },
    ],
    // A series can have both, if its metric has changed.
    ["query", "matrix", { values: [[1.7e9, "1"]], histograms: [point] }, {}],
  ] as const) {
    world.answers = {
      [path]: { resultType, result: [{ metric: up, ...key }] },
    };
    expect(await ask(input)).toMatchObject({
      error: {
        _tag: "RequestFailed",
        reason: expect.stringContaining("such as histogram_avg("),
      },
    });
  }
}, 60_000);

test("a series without a value is no answer", async () => {
  for (const resultType of ["vector", "matrix"]) {
    world.answers = { query: { resultType, result: [{ metric: up }] } };
    expect(await ask({})).toMatchObject({
      error: {
        _tag: "RequestFailed",
        reason: expect.stringContaining("has no value"),
      },
    });
  }
}, 60_000);

test("a query for a time gives the lowest and the highest of all points", async () => {
  const matrix = (values: ReadonlyArray<string>) => ({
    query_range: {
      resultType: "matrix",
      result: [
        {
          metric: up,
          values: values.map((value, index) => [1_700_000_000 + index, value]),
        },
      ],
    },
  });
  const day = { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" };
  world.answers = matrix(["0.2", "10", "NaN", "9"]);
  expect(await ask(day)).toEqual({
    series: [
      {
        labels: up,
        samples: [
          { time: "2023-11-14T22:13:20.000Z", value: "0.2" },
          { time: "2023-11-14T22:13:21.000Z", value: "10" },
          { time: "2023-11-14T22:13:22.000Z", value: "NaN" },
          { time: "2023-11-14T22:13:23.000Z", value: "9" },
        ],
        thinned: false,
        lowest: { time: "2023-11-14T22:13:20.000Z", value: "0.2" },
        highest: { time: "2023-11-14T22:13:21.000Z", value: "10" },
      },
    ],
    found: 1,
    more: false,
    step: "87s",
    warnings: [],
  });
  expect(world.asked[0]).toMatchObject({
    path: "query_range",
    params: { start: "2026-01-01T00:00:00.000Z", step: "87s" },
  });

  const many = Array.from({ length: 1001 }, () => "10");
  world.answers = matrix(many.with(7, "+Inf").with(13, "-5"));
  const thin = await ask({ ...day, step: "1m" });
  expect(thin).toMatchObject({
    series: [
      {
        samples: {
          length: 30,
          29: { time: "2023-11-14T22:30:00.000Z", value: "10" },
        },
        thinned: true,
        lowest: { time: "2023-11-14T22:13:33.000Z", value: "-5" },
        highest: { time: "2023-11-14T22:13:27.000Z", value: "+Inf" },
      },
    ],
    step: "1m",
  });
  world.answers = matrix(["NaN"]);
  expect(await ask(day)).not.toHaveProperty("series.0.lowest");
}, 60_000);

test("read-prometheus-status says what is down, what fires, and which rules are broken", async () => {
  const list = (...first: ReadonlyArray<unknown>) => ({
    first,
    found: first.length,
    more: false,
  });
  expect(await run("read-prometheus-status", {})).toEqual({
    targetsUp: 1,
    targetsNotUp: list(
      {
        job: "worker",
        instance: "http://10.0.0.3/a?token=<hidden>",
        health: "unknown",
        lastError: "",
      },
      {
        job: "db",
        instance: "http://10.0.0.2:9187/metrics?token=<hidden>",
        health: "down",
        lastError:
          'Get "http://10.0.0.2:9187/metrics?token=<hidden>": connection refused',
      },
    ),
    alerts: list(
      expect.objectContaining({
        state: "firing",
        labels: {
          alertname: "Api",
          severity: "critical",
          instance: "http://a/?key=<hidden>",
        },
      }),
      expect.objectContaining({ state: "pending" }),
    ),
    alertRules: 3,
    brokenRules: list(
      {
        name: "Broken",
        type: "alerting",
        health: "err",
        lastError: "found duplicate series, TOKEN=<hidden>",
      },
      {
        name: "job:errors",
        type: "recording",
        health: "err",
        lastError: "many-to-many matching",
      },
    ),
    warnings: [],
  });
  world.answers = {
    targets: {
      activeTargets: Array.from({ length: 51 }, () => ({
        labels: {},
        scrapeUrl: "x",
        health: "down",
      })),
    },
    rules: { groups: [] },
  };
  world.warnings = ["a part is missing"];
  expect(await run("read-prometheus-status", {})).toMatchObject({
    targetsNotUp: { first: { length: 50 }, found: 51, more: true },
    alerts: list(),
    alertRules: 0,
    warnings: ["a part is missing", "a part is missing"],
  });
  // If one of the two is missing, nobody knows if all is well.
  for (const missing of ["targets", "rules"]) {
    world.answers = { ...ANSWERS, [missing]: undefined };
    expect(await run("read-prometheus-status", {})).toMatchObject(
      failure(`${missing} is not allowed`, { status: 403 }),
    );
  }
}, 60_000);

test("an error has the words of Prometheus, and the token goes only to its address", async () => {
  world.answers = { query: "odd" };
  expect(await ask({})).toMatchObject(failure("cannot read the answer"));
  const error = 'invalid parameter "query": 1:4: parse error';
  world.refusal = () =>
    Response.json(
      { status: "error", errorType: "bad_data", error },
      { status: 400 },
    );
  expect(await ask({ query: "bad(" })).toMatchObject(
    failure("1:4: parse error", { status: 400 }),
  );

  world.refusal = () => new Response(`No: Bearer ${TOKEN}`, { status: 401 });
  const own = { PROMETHEUS_TOKEN: TOKEN };
  expect(await ask({}, own)).toMatchObject(
    failure("No: Bearer <redacted>", { status: 401 }),
  );
  expect(world.asked.at(-1)?.token).toBe(`Bearer ${TOKEN}`);
  world.refusal = () => Response.redirect(`${PROMETHEUS_URL}/steal`);
  expect(await ask({}, own)).toMatchObject(failure("", { status: 302 }));
  expect(world.asked.map(({ path }) => path)).not.toContain("/steal");

  world.asked = [];
  expect(
    await ask({}, { PROMETHEUS_TOKEN: "op://missing-vault/item/field" }),
  ).toMatchObject({ error: { _tag: "SecretMissing", isSet: true } });
  for (const url of ["", "localhost:9090"]) {
    expect(await ask({}, { PROMETHEUS_URL: url })).toMatchObject(
      failure("Set PROMETHEUS_URL"),
    );
  }
  expect(world.asked).toEqual([]);
}, 60_000);

test("an agent sees what each time means", () => {
  const { stdout } = Bun.spawnSync(
    [process.execPath, MAIN, "show", "query-prometheus"],
    { cwd: home, env: { HOME: home, SUCO_DATA: "memory" } },
  );
  expect(JSON.parse(String(stdout))).toMatchObject({
    input: {
      properties: {
        from: { description: expect.stringContaining("not only one moment") },
        to: { description: "Default: now" },
      },
    },
  });
});
