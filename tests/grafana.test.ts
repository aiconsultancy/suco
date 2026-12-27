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
const TOKEN = "glsa_test_service_account_token_12345";
const AM = "/api/alertmanager/grafana/api/v2";

const Json = Schema.Record(Schema.String, Schema.Unknown);
const Save = Schema.Struct({
  dashboard: Schema.StructWithRest(
    Schema.Struct({
      uid: Schema.String,
      title: Schema.String,
      version: Schema.optionalKey(Schema.Int),
    }),
    [Json],
  ),
  folderUid: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});
const Matcher = Schema.Struct({
  name: Schema.String,
  value: Schema.String,
  isRegex: Schema.Boolean,
  isEqual: Schema.Boolean,
});
const NewSilence = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  matchers: Schema.Array(Matcher),
  startsAt: Schema.String,
  endsAt: Schema.String,
  createdBy: Schema.String,
  comment: Schema.String,
});

interface Stored {
  readonly dashboard: typeof Save.Type.dashboard;
  readonly version: number;
  readonly folderUid: string;
  readonly provisioned: boolean;
}
type Silence = typeof NewSilence.Type & {
  readonly id: string;
  readonly status: { readonly state: string };
};
const world: {
  stored: Map<string, Stored>;
  silences: Array<Silence>;
  posts: Array<unknown>;
  refusal: ((request: Request) => Response | undefined) | undefined;
} = { stored: new Map(), silences: [], posts: [], refusal: undefined };

const PANELS = [{ id: 1, title: "p99", type: "text" }];
const API = { uid: "api", title: "API", tags: ["api"], panels: PANELS };
beforeEach(() => {
  world.stored = new Map([
    [
      "api",
      { dashboard: API, version: 2, folderUid: "ops", provisioned: false },
    ],
    [
      "file",
      {
        dashboard: { uid: "file", title: "From a file" },
        version: 1,
        folderUid: "",
        provisioned: true,
      },
    ],
  ]);
  world.silences = [];
  world.posts = [];
  world.refusal = undefined;
});

const no = (status: number, message: string) =>
  Response.json({ message }, { status });
/** The path of the address is in it, as in the real one. */
const linkOf = (uid: string) => `/grafana/d/${uid}/${uid}`;
const save = (body: unknown) => {
  const { dashboard, folderUid = "" } = Schema.decodeUnknownSync(Save)(body);
  const { uid } = dashboard;
  const old = world.stored.get(uid);
  if (old?.provisioned === true) {
    return no(400, "Cannot save provisioned dashboard");
  }
  if (old !== undefined && old.version !== dashboard.version) {
    return no(409, "Dashboard already exists. Use overwrite flag to update.");
  }
  const version = (old?.version ?? 0) + 1;
  world.stored.set(uid, { dashboard, version, folderUid, provisioned: false });
  return Response.json({
    id: 7,
    uid,
    url: linkOf(uid),
    version,
    status: "success",
  });
};

const ALERTS = [
  { alertname: "Disk", env: "prod" },
  { alertname: "Errors", env: "prod" },
  { alertname: "Errors", env: "staging" },
  { alertname: "Errors" },
];
const isSilenced = (labels: Readonly<Record<string, string | undefined>>) =>
  world.silences.some(({ matchers }) =>
    matchers.every(({ name, value }) => (labels[name] ?? "") === value),
  );
const alerts = (query: URLSearchParams) =>
  ALERTS.map((labels) => ({
    labels,
    annotations: {},
    startsAt: "2026-01-01T00:05:00.000Z",
    status: { state: isSilenced(labels) ? "suppressed" : "active" },
  })).filter(
    ({ status }) =>
      query.get("silenced") !== "false" || status.state === "active",
  );
const silence = (body: unknown) => {
  const one = Schema.decodeUnknownSync(NewSilence)(body);
  const id = one.id ?? `silence-${String(world.silences.length + 1)}`;
  world.silences = [
    ...world.silences.filter((other) => other.id !== id),
    { ...one, id, status: { state: "active" } },
  ];
  return Response.json({ silenceID: id }, { status: 202 });
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const { pathname, searchParams } = new URL(request.url);
    const path = pathname.replace(/^\/grafana/u, "");
    if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) {
      return no(401, `No: ${String(request.headers.get("authorization"))}`);
    }
    const refused = world.refusal?.(request);
    if (refused !== undefined) {
      return refused;
    }
    if (request.method === "POST") {
      const body: unknown = await request.json();
      world.posts.push(body);
      return path === `${AM}/silences` ? silence(body) : save(body);
    }
    if (path === "/api/search") {
      const all = [...world.stored.values()]
        .filter(({ dashboard }) =>
          dashboard.title
            .toLowerCase()
            .includes((searchParams.get("query") ?? "").toLowerCase()),
        )
        .map(({ dashboard: { uid, title }, folderUid }) => ({
          id: 7,
          uid,
          title,
          url: linkOf(uid),
          type: "dash-db",
          tags: searchParams.getAll("tag"),
          ...(folderUid && { folderUid, folderTitle: "Operations" }),
        }));
      return Response.json(all.slice(0, Number(searchParams.get("limit"))));
    }
    if (path === `${AM}/alerts`) {
      return Response.json(alerts(searchParams));
    }
    if (path === `${AM}/silences`) {
      return Response.json(world.silences);
    }
    const uid = decodeURIComponent(path.replace("/api/dashboards/uid/", ""));
    const found = world.stored.get(uid);
    if (found === undefined) {
      return no(404, "Dashboard not found");
    }
    const { dashboard, ...meta } = found;
    return Response.json({
      meta: { ...meta, url: linkOf(uid), folderTitle: "Operations" },
      dashboard: { ...dashboard, id: 7, version: meta.version },
    });
  },
});
const ORIGIN = `http://127.0.0.1:${String(server.port)}`;
const GRAFANA_URL = `${ORIGIN}/grafana`;

const home = mkdtempSync(join(tmpdir(), "suco-grafana-"));
beforeAll(() => {
  addFor(home, "grafana");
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
        GRAFANA_URL,
        GRAFANA_TOKEN: TOKEN,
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
const failure = (reason: string, more = {}) => ({
  error: {
    _tag: "RequestFailed",
    reason: expect.stringContaining(reason),
    ...more,
  },
});

test("find-grafana-dashboards gives the link of each, and says if there are more", async () => {
  const find = (input: object, env?: Readonly<Record<string, string>>) =>
    run("find-grafana-dashboards", input, env);
  const api = {
    uid: "api",
    title: "API",
    url: `${GRAFANA_URL}/d/api/api`,
    folderTitle: "Operations",
    tags: ["prod"],
  };
  expect(await find({ query: "api", tag: "prod" })).toEqual({
    dashboards: [api],
    more: false,
  });
  expect(await find({}, { GRAFANA_URL: `${GRAFANA_URL}//` })).toMatchObject({
    dashboards: { length: 2 },
  });
  for (let index = 0; index < 24; index += 1) {
    const uid = `more-${String(index)}`;
    world.stored.set(uid, {
      dashboard: { uid, title: uid },
      version: 1,
      folderUid: "",
      provisioned: false,
    });
  }
  expect(await find({})).toMatchObject({
    dashboards: { length: 25 },
    more: true,
  });
}, 60_000);

const ensure = (dashboard: object, more = {}) =>
  run("ensure-grafana-dashboard", { dashboard, ...more });

test("ensure-grafana-dashboard changes only what the caller has read", async () => {
  const url = `${GRAFANA_URL}/d/api/api`;
  // The order of the keys means nothing, and Grafana sets these three itself.
  expect(
    await ensure({
      panels: [{ type: "text", title: "p99", id: 1 }],
      title: "API",
      tags: ["api"],
      uid: "api",
      id: 99,
      version: 40,
      iteration: 1,
    }),
  ).toEqual({ uid: "api", url, version: 2, changed: false });

  // Without its tags, it is another one.
  const less = { uid: "api", title: "API", panels: PANELS, id: 99, version: 2 };
  const conflict = {
    _tag: "AbilityFailed",
    ability: "ensure-grafana-dashboard",
    error: {
      _tag: "DashboardConflict",
      provisioned: false,
      reason: expect.stringContaining("read-grafana-dashboard"),
    },
  };
  const firstConflict = await ensure(less);
  expect(firstConflict).toEqual(conflict);
  const conflictText = JSON.stringify(firstConflict);
  expect(conflictText).not.toContain("p99");
  expect(conflictText).not.toContain("2");
  expect(await ensure(less, { version: 1 })).toEqual(conflict);
  expect(await ensure(API, { folderUid: "new" })).toEqual(conflict);
  expect(world.posts).toEqual([]);

  expect(await ensure(less, { version: 2, message: "Fewer tags" })).toEqual({
    uid: "api",
    url,
    version: 3,
    changed: true,
  });
  // It stays in its folder, and the `id` of another Grafana does not go out.
  expect(world.posts).toEqual([
    {
      dashboard: { uid: "api", title: "API", panels: PANELS, version: 2 },
      folderUid: "ops",
      message: "Fewer tags",
    },
  ]);
  expect(await ensure(less)).toMatchObject({ version: 3, changed: false });
  expect(await ensure(less, { version: 3, folderUid: "new" })).toMatchObject({
    version: 4,
    changed: true,
  });
  expect(world.stored.get("api")?.folderUid).toBe("new");

  // Somebody deleted it after the caller read it.
  const gone = { uid: "a/b", title: "New" };
  expect(await ensure(gone, { version: 1 })).toMatchObject({
    error: {
      _tag: "DashboardConflict",
      reason: expect.stringContaining("not there any more"),
    },
  });
  expect(world.stored.has("a/b")).toBe(false);
  expect(await ensure(gone)).toMatchObject({
    version: 1,
    changed: true,
  });
}, 60_000);

test("read-grafana-dashboard reads all keys, fails on a wrong uid, and feeds ensure-grafana-dashboard", async () => {
  const read = (uid: string) => run("read-grafana-dashboard", { uid });
  const extra = { uid: "custom", title: "Custom", customPlugin: { keep: 1 } };
  world.stored.set("custom", {
    dashboard: extra,
    version: 3,
    folderUid: "ops",
    provisioned: false,
  });

  const got = await read("custom");
  expect(got).toEqual({
    dashboard: { ...extra, id: 7, version: 3 },
    version: 3,
    folderUid: "ops",
    url: `${GRAFANA_URL}/d/custom/custom`,
    provisioned: false,
  });
  expect(await read("file")).toEqual({
    dashboard: { uid: "file", title: "From a file", id: 7, version: 1 },
    version: 1,
    folderUid: "",
    url: `${GRAFANA_URL}/d/file/file`,
    provisioned: true,
  });
  expect(await read("no-such-uid")).toMatchObject(
    failure("Dashboard not found", { status: 404 }),
  );

  // Read, change, ensure with the version that was read.
  const parsed = Schema.decodeUnknownSync(
    Schema.Struct({ dashboard: Json, version: Schema.Int }),
  )(got);
  expect(
    await ensure(
      { ...parsed.dashboard, title: "Custom v2" },
      { version: parsed.version, message: "Rename" },
    ),
  ).toEqual({
    uid: "custom",
    url: `${GRAFANA_URL}/d/custom/custom`,
    version: 4,
    changed: true,
  });
  expect(await read("custom")).toMatchObject({
    version: 4,
    folderUid: "ops",
    dashboard: { title: "Custom v2", customPlugin: { keep: 1 } },
  });
}, 60_000);

test("ensure-grafana-dashboard says if it comes from a file, or if nobody knows what happened", async () => {
  const file = { uid: "file", title: "Mine" };
  const fileConflict = await ensure(file);
  expect(fileConflict).toEqual({
    _tag: "AbilityFailed",
    ability: "ensure-grafana-dashboard",
    error: {
      _tag: "DashboardConflict",
      provisioned: true,
      reason: expect.stringContaining("make the change in that file"),
    },
  });
  expect(JSON.stringify(fileConflict)).not.toContain("From a file");
  expect(JSON.stringify(fileConflict)).not.toContain("1");
  expect(await ensure(file, { version: 1 })).toMatchObject(
    failure("Cannot save provisioned dashboard", { status: 400 }),
  );
  expect(await ensure({ title: "Without a uid" })).toMatchObject({
    _tag: "InvalidAbilityInput",
  });
  // Somebody changes it between the two requests.
  world.refusal = ({ method }) =>
    method === "POST" ? no(409, "Dashboard already exists") : undefined;
  const mine = { ...API, title: "Mine" };
  expect(await ensure(mine, { version: 2 })).toMatchObject(
    failure("Dashboard already exists", { status: 409 }),
  );
  world.refusal = ({ method }) =>
    method === "POST" ? no(502, "upstream timeout") : undefined;
  expect(await ensure(mine, { version: 2 })).toMatchObject({
    error: { _tag: "RequestUncertain", status: 502 },
  });
  // Without a right, nobody knows if there is one.
  world.refusal = () => no(403, "Permissions needed: dashboards:read");
  expect(await ensure(mine)).toMatchObject(
    failure("dashboards:read", { status: 403 }),
  );
}, 60_000);

const silenceFor = (durationMinutes: number, labels: object, more = {}) =>
  run("silence-grafana-alert", {
    labels,
    durationMinutes,
    comment: "Deploy",
    ...more,
  });

test("read-grafana-alerts also gives those that are silenced", async () => {
  await silenceFor(30, { alertname: "Disk" });
  const read = () => run("read-grafana-alerts", {});
  const one = (state: string, labels: object) => ({
    labels,
    state,
    startsAt: "2026-01-01T00:05:00.000Z",
  });
  const [disk = {}, ...others] = ALERTS;
  expect(await read()).toEqual({
    alerts: [
      ...others.map((labels) => one("active", labels)),
      one("suppressed", disk),
    ],
    found: 4,
    more: false,
  });
  world.refusal = () => no(403, "Permissions needed: alert.instances:read");
  expect(await read()).toMatchObject(failure("alert.instances:read"));
}, 60_000);

test("silence-grafana-alert silences exact labels, and says how many alerts have them", async () => {
  const errors = { alertname: "Errors" };
  // These are others, though they look alike.
  const exact = {
    name: "alertname",
    value: "Errors",
    isRegex: false,
    isEqual: true,
  };
  const other = {
    startsAt: "2026-01-01T00:00:00.000Z",
    endsAt: "2100-01-01T00:00:00.000Z",
    createdBy: "x",
    comment: "Deploy",
    status: { state: "active" },
  };
  const others = [
    { ...other, id: "regex", matchers: [{ ...exact, isRegex: true }] },
    { ...other, id: "not", matchers: [{ ...exact, isEqual: false }] },
    { ...other, id: "more", matchers: [exact, { ...exact, name: "env" }] },
    { ...other, id: "old", status: { state: "expired" }, matchers: [exact] },
  ];
  world.silences = [...others];
  // What a person made stays as it is, and is enough if it lasts long enough.
  const person = { ...other, id: "person", comment: "Mine" };
  const soon = new Date(Date.now() + 600_000).toISOString();
  world.silences.push({ ...person, matchers: [exact], endsAt: soon });
  const first = await silenceFor(30, errors, { createdBy: "ops" });
  expect(first).toMatchObject({
    id: "silence-6",
    silencesAlerts: 3,
    changed: true,
  });
  expect(world.posts).toMatchObject([
    { matchers: [exact], createdBy: "ops", comment: "Deploy" },
  ]);
  expect(world.silences.find(({ id }) => id === "person")?.endsAt).toBe(soon);

  // Its alerts are silenced now, but they still have these labels.
  const same = { ...Object(first), changed: false };
  expect(await silenceFor(30, errors)).toEqual(same);
  expect(await silenceFor(1, errors)).toMatchObject({
    id: "person",
    changed: false,
  });
  expect(world.posts).toHaveLength(1);
  // It ends before the caller wants that, so there is one more, and nobody loses the first.
  const start = Date.now();
  const longer = Schema.decodeUnknownSync(
    Schema.Struct({ id: Schema.String, endsAt: Schema.String }),
  )(await silenceFor(60, errors));
  expect(longer.id).toBe("silence-7");
  expect(Date.parse(longer.endsAt) - start).toBeGreaterThanOrEqual(3_600_000);
  expect(world.silences).toHaveLength(7);
  expect(await silenceFor(45, errors)).toMatchObject({
    id: "silence-7",
    changed: false,
  });

  expect(await silenceFor(10_080, { ...errors, env: "prod" })).toMatchObject({
    silencesAlerts: 1,
  });
  expect(await silenceFor(5, { alertname: "Error" })).toMatchObject({
    silencesAlerts: 0,
  });
  for (const [minutes, labels] of [
    [30, { env: "prod" }],
    [30, { alertname: "" }],
    // For Grafana, this fits to each alert without the label.
    [30, { ...errors, env: "" }],
    [10_081, errors],
    [0, errors],
  ] as const) {
    expect(await silenceFor(minutes, labels)).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }
}, 60_000);

test("the token goes only to the address of the setting", async () => {
  const read = (env: Readonly<Record<string, string>>) =>
    run("read-grafana-alerts", {}, env);
  expect(
    await read({ GRAFANA_TOKEN: "glsa_wrong_token_987654" }),
  ).toMatchObject(failure("No: Bearer <redacted>", { status: 401 }));
  expect(await read({ GRAFANA_TOKEN: "" })).toMatchObject({
    error: { _tag: "SecretMissing", secret: "GRAFANA_TOKEN" },
  });
  for (const url of ["", "localhost:3000"]) {
    expect(await read({ GRAFANA_URL: url })).toMatchObject(
      failure("Set GRAFANA_URL"),
    );
  }
  const paths: Array<string> = [];
  world.refusal = ({ url }) => {
    paths.push(new URL(url).pathname);
    return Response.redirect(`${ORIGIN}/steal`);
  };
  expect(await read({})).toMatchObject(failure("", { status: 302 }));
  expect(paths).toEqual([`/grafana${AM}/alerts`]);
}, 60_000);
