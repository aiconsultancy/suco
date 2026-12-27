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
const TOKEN = "hetzner_test_token_123456";

interface Server {
  readonly id: number;
  readonly name: string;
  readonly type: string;
  readonly location: string;
  status: string;
  readonly ipv4: string | null;
  readonly ipv6: string | null;
  readonly labels: Record<string, string>;
  readonly deleteProtection: boolean;
  bootReads?: number | null;
  pendingDelete?: boolean;
}

interface Action {
  readonly id: number;
  readonly serverId: number;
  readonly outcome: "success" | "error";
  readonly completesAfter: number;
  polls: number;
  applied: boolean;
}

interface CreateBody {
  readonly name: string;
  readonly server_type: string;
  readonly image: string;
  readonly location: string;
  readonly ssh_keys: ReadonlyArray<string>;
  readonly labels?: Record<string, string>;
  readonly user_data?: string;
}

interface State {
  readonly servers: Map<number, Server>;
  readonly actions: Map<number, Action>;
  readonly creates: Array<CreateBody>;
  readonly pages: Array<number>;
  readonly lookTimes: Array<number>;
  nextServerId: number;
  nextActionId: number;
  rateLimit: boolean;
  redirect: boolean;
  trapUrl: string;
  raceName: string;
  failPoll: boolean;
  failGet: boolean;
  neverGone: boolean;
  failDelete: boolean;
  watching: boolean;
  /** Its list has each server, also with another name. */
  ignoresName: boolean;
}

const emptyState = (): State => ({
  servers: new Map(),
  actions: new Map(),
  creates: [],
  pages: [],
  lookTimes: [],
  nextServerId: 1,
  nextActionId: 1,
  rateLimit: false,
  redirect: false,
  trapUrl: "",
  raceName: "",
  failPoll: false,
  failGet: false,
  neverGone: false,
  failDelete: false,
  watching: false,
  ignoresName: false,
});

let state = emptyState();
let home = "";
let apiUrl = "";
let server: ReturnType<typeof Bun.serve>;

const CreateBodySchema = Schema.Struct({
  name: Schema.String,
  server_type: Schema.String,
  image: Schema.String,
  location: Schema.String,
  ssh_keys: Schema.Array(Schema.String),
  labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  user_data: Schema.optionalKey(Schema.String),
});

const monthly = (type: string, location: string) => {
  if (location === "fsn1") {
    return { net: "5.5000", gross: "6.5450" };
  }
  if (type === "cx22") {
    return { net: "3.0000", gross: "3.5700" };
  }
  if (type === "cpx22") {
    return { net: "5.0000", gross: "5.9500" };
  }
  return { net: "4.0000", gross: "4.7600" };
};

const prices = (one: Server) =>
  ["nbg1", "fsn1", "hel1"].map((location) => ({
    location,
    price_monthly: monthly(one.type, location),
    price_hourly: { net: "0.0100", gross: "0.0119" },
    included_traffic: 21_000_000_000_000,
    price_per_tb_traffic: { net: "1.0000", gross: "1.1900" },
  }));

const serverJson = (one: Server) => ({
  id: one.id,
  name: one.name,
  status: one.status,
  created: "2026-01-01T00:00:00Z",
  public_net: {
    ipv4:
      one.ipv4 === null
        ? null
        : { id: one.id, ip: one.ipv4, blocked: false, dns_ptr: "" },
    ipv6:
      one.ipv6 === null
        ? null
        : { id: one.id, ip: one.ipv6, blocked: false, dns_ptr: [] },
    floating_ips: [],
    firewalls: [],
  },
  private_net: [],
  server_type: {
    id: 1,
    name: one.type,
    description: one.type.toUpperCase(),
    cores: 2,
    memory: 4,
    disk: 40,
    prices: prices(one),
    storage_type: "local",
    cpu_type: "shared",
    architecture: "x86",
    locations: [],
  },
  location: {
    id: 1,
    name: one.location,
    description: one.location,
    country: "DE",
    city: "Nuremberg",
    latitude: 49.4,
    longitude: 11.1,
    network_zone: "eu-central",
  },
  image: null,
  iso: null,
  rescue_enabled: false,
  locked: false,
  backup_window: null,
  outgoing_traffic: 0,
  ingoing_traffic: 0,
  included_traffic: 0,
  protection: { delete: one.deleteProtection, rebuild: false },
  labels: one.labels,
  volumes: [],
  load_balancers: [],
  primary_disk_size: 40,
});

const actionJson = (
  action: Action,
  status: "running" | "success" | "error",
) => ({
  id: action.id,
  command: "start_server",
  status,
  progress: status === "success" ? 100 : 0,
  started: "2026-01-01T00:00:00Z",
  finished: status === "running" ? null : "2026-01-01T00:00:01Z",
  resources: [{ id: action.serverId, type: "server" }],
  error:
    status === "error"
      ? { code: "action_failed", message: "Action failed" }
      : null,
});

const addAction = (input: Omit<Action, "polls" | "applied">): Action => {
  const action: Action = { ...input, polls: 0, applied: false };
  state.actions.set(action.id, action);
  return action;
};

const pollAction = (action: Action) => {
  action.polls += 1;
  const finished = action.polls >= action.completesAfter;
  let status: "running" | "success" | "error" = "running";
  if (finished) {
    status = action.outcome === "error" ? "error" : "success";
  }
  if (status === "success" && !action.applied) {
    action.applied = true;
    const one = state.servers.get(action.serverId);
    if (one !== undefined) {
      one.status = "running";
    }
  }
  return actionJson(action, status);
};

const bad = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message, details: null } }, { status });

const handle = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  const auth = request.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${TOKEN}`) {
    return bad(401, "unauthorized", `unable to authenticate ${auth}`);
  }
  if (state.rateLimit) {
    return Response.json(
      {
        error: { code: "rate_limit_exceeded", message: "Rate limit exceeded" },
      },
      {
        status: 429,
        headers: {
          "RateLimit-Reset": String(Math.floor(Date.now() / 1000) + 90),
        },
      },
    );
  }
  if (state.redirect && request.method === "POST" && parts[1] === "servers") {
    return new Response(null, {
      status: 302,
      headers: { location: state.trapUrl },
    });
  }
  if (parts[1] === "servers" && parts.length === 2) {
    if (request.method === "GET") {
      const page = Number(url.searchParams.get("page") ?? "1");
      const perPage = Number(url.searchParams.get("per_page") ?? "25");
      state.pages.push(page);
      if (state.watching) {
        state.lookTimes.push(Date.now());
      }
      const wanted = url.searchParams.get("name");
      const all = [...state.servers.values()]
        .filter(
          (s) => state.ignoresName || wanted === null || s.name === wanted,
        )
        .toSorted((a, b) => a.id - b.id);
      const start = (page - 1) * perPage;
      const pageServers = all.slice(start, start + perPage);
      for (const one of pageServers) {
        if (one.pendingDelete === true) {
          state.servers.delete(one.id);
        }
      }
      return Response.json({
        servers: pageServers.map(serverJson),
        meta: {
          pagination: {
            page,
            per_page: perPage,
            previous_page: page > 1 ? page - 1 : null,
            next_page: start + perPage < all.length ? page + 1 : null,
            last_page: Math.max(1, Math.ceil(all.length / perPage)),
            total_entries: all.length,
          },
        },
      });
    }
    if (request.method === "POST") {
      const body = Schema.decodeUnknownSync(CreateBodySchema)(
        await request.json(),
      );
      if (body.name === state.raceName) {
        const id = state.nextServerId++;
        state.servers.set(id, {
          id,
          name: body.name,
          type: "cx22",
          location: body.location,
          status: "running",
          ipv4: `203.0.113.${String(id)}`,
          ipv6: `2001:db8::${id.toString(16)}`,
          labels: {},
          deleteProtection: false,
        });
        return bad(409, "uniqueness_error", "The name is already used");
      }
      if (body.ssh_keys.includes("missing-key")) {
        return bad(422, "invalid_input", "SSH key not found: missing-key");
      }
      if (body.name.startsWith("fail500-")) {
        const id = state.nextServerId++;
        state.servers.set(id, {
          id,
          name: body.name,
          type: body.server_type,
          location: body.location,
          status: "initializing",
          ipv4: `203.0.113.${String(id)}`,
          ipv6: `2001:db8::${id.toString(16)}`,
          labels: body.labels ?? {},
          deleteProtection: false,
        });
        return bad(500, "server_error", "backend failed");
      }
      state.creates.push(body);
      const id = state.nextServerId++;
      const created: Server = {
        id,
        name: body.name,
        type: body.server_type,
        location: body.location,
        status: "initializing",
        ipv4: `203.0.113.${String(id)}`,
        ipv6: `2001:db8::${id.toString(16)}`,
        labels: body.labels ?? {},
        deleteProtection: false,
      };
      state.servers.set(id, created);
      const slow = body.name.startsWith("slow-");
      const broken = body.name.startsWith("broken-");
      const createAction = addAction({
        id: state.nextActionId++,
        serverId: id,
        outcome: broken ? "error" : "success",
        completesAfter: slow ? 1_000_000 : 1,
      });
      const startAction = addAction({
        id: state.nextActionId++,
        serverId: id,
        outcome: "success",
        completesAfter: slow ? 1_000_000 : 2,
      });
      return Response.json(
        {
          server: serverJson(created),
          action: actionJson(createAction, "running"),
          next_actions: [actionJson(startAction, "running")],
          root_password: "ROOTPASS_LEAK",
        },
        { status: 201 },
      );
    }
  }
  if (parts[1] === "servers" && parts[2] === "actions") {
    if (state.failPoll) {
      return bad(500, "server_error", "backend failed");
    }
    const action = state.actions.get(Number(parts[3]));
    if (action === undefined) {
      return bad(404, "not_found", "action not found");
    }
    return Response.json({ action: pollAction(action) });
  }
  if (parts[1] === "servers" && parts.length === 3) {
    const id = Number(parts[2]);
    const one = state.servers.get(id);
    if (request.method === "GET") {
      if (state.watching) {
        state.lookTimes.push(Date.now());
      }
      if (one === undefined) {
        return bad(404, "not_found", "server not found");
      }
      if (state.failGet && one.pendingDelete === true) {
        return bad(500, "server_error", "backend failed");
      }
      if (
        one.status === "initializing" &&
        one.bootReads !== undefined &&
        one.bootReads !== null
      ) {
        if (one.bootReads <= 0) {
          one.status = "running";
        } else {
          one.bootReads -= 1;
        }
      }
      const gone = one.pendingDelete === true && !state.neverGone;
      const response = Response.json({ server: serverJson(one) });
      if (gone) {
        state.servers.delete(one.id);
      }
      return response;
    }
    if (request.method === "DELETE") {
      if (state.failDelete) {
        return bad(500, "server_error", "backend failed");
      }
      if (one === undefined) {
        return bad(404, "not_found", "server not found");
      }
      if (one.deleteProtection) {
        return bad(423, "protected", "server deletion is protected");
      }
      one.pendingDelete = true;
      state.watching = true;
      return Response.json({
        action: { id: 1, status: "running", error: null },
      });
    }
  }
  return bad(404, "not_found", `no route ${request.method} ${url.pathname}`);
};

const suco = async (
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {},
) => {
  const child = Bun.spawn([process.execPath, MAIN, ...args], {
    cwd: home,
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: home,
      SUCO_DATA: "memory",
      HETZNER_API_URL: apiUrl,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    stdout,
    stderr,
    exitCode,
    text: exitCode === 0 ? stdout : stderr,
  };
};

const run = async (
  name: string,
  input: Readonly<Record<string, unknown>>,
  env: Readonly<Record<string, string>> = {},
) => {
  const result = await suco(["run", name, "--input", JSON.stringify(input)], {
    HETZNER_API_TOKEN: TOKEN,
    ...env,
  });
  let output: unknown;
  try {
    output = JSON.parse(result.text);
  } catch {
    throw new Error(result.text);
  }
  return { ...result, output };
};

const failed = (
  tag: string,
  fields: Readonly<Record<string, unknown>> = {},
) => ({ _tag: "AbilityFailed", error: { _tag: tag, ...fields } });

const seed = (one: Partial<Server> & { readonly name: string }) => {
  const id = one.id ?? state.nextServerId++;
  if (one.id !== undefined) {
    state.nextServerId = Math.max(state.nextServerId, id + 1);
  }
  const created: Server = {
    id,
    name: one.name,
    type: one.type ?? "cpx22",
    location: one.location ?? "nbg1",
    status: one.status ?? "running",
    ipv4: one.ipv4 === undefined ? `203.0.113.${String(id)}` : one.ipv4,
    ipv6: one.ipv6 === undefined ? `2001:db8::${id.toString(16)}` : one.ipv6,
    labels: one.labels ?? {},
    deleteProtection: one.deleteProtection ?? false,
    ...(one.bootReads === undefined ? {} : { bootReads: one.bootReads }),
  };
  state.servers.set(id, created);
  return created;
};

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-hetzner-"));
  addFor(home, "hetzner");
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
  apiUrl = `${new URL(server.url).origin}/v1`;
});

afterAll(() => {
  void server.stop(true);
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  state = emptyState();
});

test("read-hetzner-servers reads all pages, labels, other location price and exact fields", async () => {
  for (let id = 1; id <= 51; id++) {
    seed({
      id,
      name: `s-${String(id)}`,
      labels: id === 1 ? { env: "prod" } : {},
      ...(id === 2 ? { ipv4: null } : {}),
      ...(id === 3 ? { location: "fsn1" } : {}),
    });
  }
  state.nextServerId = 100;
  const result = await run("read-hetzner-servers", {});
  expect(result.exitCode).toBe(0);
  expect(result.output).toMatchObject({ more: false });
  const decoded = Schema.decodeUnknownSync(
    Schema.Struct({
      servers: Schema.Array(Schema.Unknown),
      more: Schema.Boolean,
    }),
  )(result.output);
  expect(decoded.servers).toHaveLength(51);
  expect(decoded.servers[0]).toMatchObject({
    id: 1,
    name: "s-1",
    status: "running",
    serverType: "cpx22",
    location: "nbg1",
    ipv4: "203.0.113.1",
    ipv6: "2001:db8::1",
    labels: { env: "prod" },
    priceMonthly: { net: "5.0000", gross: "5.9500" },
  });
  expect(decoded.servers[1]).toMatchObject({
    id: 2,
    name: "s-2",
    ipv4: null,
    ipv6: "2001:db8::2",
  });
  expect(decoded.servers[2]).toMatchObject({
    id: 3,
    location: "fsn1",
    priceMonthly: { net: "5.5000", gross: "6.5450" },
  });
  expect(state.pages).toEqual([1, 2]);
});

test("read reports more true, and ensure finds a name in a project with many servers", async () => {
  for (let id = 1; id <= 201; id++) {
    seed({ id, name: `m-${String(id)}` });
  }
  state.nextServerId = 500;
  const read = await run("read-hetzner-servers", {});
  expect(read.exitCode).toBe(0);
  expect(read.output).toMatchObject({ more: true });
  const decoded = Schema.decodeUnknownSync(
    Schema.Struct({
      servers: Schema.Array(Schema.Unknown),
      more: Schema.Boolean,
    }),
  )(read.output);
  expect(decoded.servers).toHaveLength(200);
  expect(state.pages).toEqual([1, 2, 3, 4, 5]);
  const input = {
    serverType: "cpx22",
    image: "ubuntu-24.04",
    location: "nbg1",
    sshKeys: ["ops"],
    timeoutSeconds: 5,
  };
  const last = await run("ensure-hetzner-server", { ...input, name: "m-201" });
  expect(last.output).toMatchObject({ changed: false, server: { id: 201 } });
  expect(state.creates).toHaveLength(0);
});

test("ensure-hetzner-server never takes a server with another name", async () => {
  state.ignoresName = true;
  seed({ id: 50, name: "db-1" });
  const made = await run("ensure-hetzner-server", {
    name: "web-1",
    serverType: "cpx22",
    image: "ubuntu-24.04",
    location: "nbg1",
    sshKeys: ["ops"],
    timeoutSeconds: 5,
  });
  expect(made.output).toMatchObject({
    changed: true,
    server: { name: "web-1" },
  });
});

test("ensure-hetzner-server creates once, waits, hides the password and respects exact names", async () => {
  const input = {
    name: "web-1",
    serverType: "cpx22",
    image: "ubuntu-24.04",
    location: "nbg1",
    sshKeys: ["ops"],
    labels: { env: "prod" },
    userData: "#cloud-config\n",
    timeoutSeconds: 5,
  };
  const first = await run("ensure-hetzner-server", input);
  expect(first.exitCode).toBe(0);
  expect(first.output).toMatchObject({
    changed: true,
    typeMatches: true,
    server: {
      id: 1,
      name: "web-1",
      status: "running",
      serverType: "cpx22",
      location: "nbg1",
      ipv4: "203.0.113.1",
      ipv6: "2001:db8::1",
      labels: { env: "prod" },
      priceMonthly: { net: "5.0000", gross: "5.9500" },
    },
  });
  expect(first.text).not.toContain("ROOTPASS_LEAK");
  expect(first.text).not.toContain("root_password");
  expect(state.creates).toEqual([
    {
      name: "web-1",
      server_type: "cpx22",
      image: "ubuntu-24.04",
      location: "nbg1",
      ssh_keys: ["ops"],
      labels: { env: "prod" },
      user_data: "#cloud-config\n",
    },
  ]);
  const second = await run("ensure-hetzner-server", input);
  expect(second.exitCode).toBe(0);
  expect(second.output).toMatchObject({
    changed: false,
    typeMatches: true,
    server: { id: 1, name: "web-1", serverType: "cpx22" },
  });
  expect(state.creates).toHaveLength(1);

  seed({ id: 50, name: "web-2", type: "cx22" });
  const otherType = await run("ensure-hetzner-server", {
    ...input,
    name: "web-2",
    serverType: "cpx22",
  });
  expect(otherType.output).toMatchObject({
    changed: false,
    typeMatches: false,
    server: { id: 50, name: "web-2", serverType: "cx22" },
  });

  seed({ id: 60, name: "web-1-extra" });
  seed({ id: 61, name: "WEB-3" });
  const notExact = await run("ensure-hetzner-server", {
    ...input,
    name: "web-1",
    serverType: "cx22",
  });
  expect(notExact.output).toMatchObject({
    changed: false,
    server: { id: 1, name: "web-1", serverType: "cpx22" },
  });
  const exact = await run("ensure-hetzner-server", {
    ...input,
    name: "web-1-extra",
    serverType: "cx22",
  });
  expect(exact.output).toMatchObject({
    changed: false,
    typeMatches: false,
    server: { id: 60, name: "web-1-extra" },
  });
  const caseDiff = await run("ensure-hetzner-server", {
    ...input,
    name: "web-3",
    serverType: "cx22",
  });
  expect(caseDiff.output).toMatchObject({
    changed: true,
    server: { name: "web-3" },
  });
}, 20_000);

test("ensure-hetzner-server waits for an existing server that is still initializing", async () => {
  seed({ id: 40, name: "booting", status: "initializing", bootReads: 1 });
  const result = await run("ensure-hetzner-server", {
    name: "booting",
    serverType: "cpx22",
    image: "ubuntu-24.04",
    location: "nbg1",
    sshKeys: ["ops"],
    timeoutSeconds: 5,
  });
  expect(result.exitCode).toBe(0);
  expect(result.output).toMatchObject({
    changed: false,
    typeMatches: true,
    server: { id: 40, name: "booting", status: "running" },
  });
  expect(state.creates).toHaveLength(0);
});

test("ensure-hetzner-server fails if another call makes the server at the same moment, and finds it then", async () => {
  state.raceName = "race-1";
  const input = {
    name: "race-1",
    serverType: "cpx22",
    image: "ubuntu-24.04",
    location: "nbg1",
    sshKeys: ["ops"],
  };
  expect((await run("ensure-hetzner-server", input)).output).toMatchObject(
    failed("RequestFailed", {
      status: 409,
      reason: expect.stringContaining("The name is already used"),
    }),
  );
  expect((await run("ensure-hetzner-server", input)).output).toMatchObject({
    changed: false,
    typeMatches: false,
    server: { name: "race-1", serverType: "cx22" },
  });
  expect(state.servers.size).toBe(1);
});

test("ensure-hetzner-server gives the id if the server does not get ready", async () => {
  const base = {
    serverType: "cpx22",
    image: "ubuntu-24.04",
    location: "nbg1",
    sshKeys: ["ops"],
    timeoutSeconds: 1,
  };
  const broken = await run("ensure-hetzner-server", {
    ...base,
    name: "broken-1",
  });
  const brokenId = [...state.servers.values()].find(
    (s) => s.name === "broken-1",
  )?.id;
  expect(broken.output).toMatchObject(
    failed("RequestUncertain", {
      reason: expect.stringContaining(`Server ${String(brokenId)} was created`),
    }),
  );
  expect(broken.text).toContain("Action failed");
  const slow = await run("ensure-hetzner-server", { ...base, name: "slow-1" });
  const slowId = [...state.servers.values()].find(
    (s) => s.name === "slow-1",
  )?.id;
  expect(slow.output).toMatchObject(
    failed("RequestUncertain", {
      reason: expect.stringContaining(`Server ${String(slowId)} was created`),
    }),
  );
});

test("ensure-hetzner-server reports uncertain with the id when waiting after create fails", async () => {
  state.failPoll = true;
  const result = await run("ensure-hetzner-server", {
    name: "poll-fail",
    serverType: "cpx22",
    image: "ubuntu-24.04",
    location: "nbg1",
    sshKeys: ["ops"],
    timeoutSeconds: 5,
  });
  expect(result.output).toMatchObject(
    failed("RequestUncertain", {
      reason: expect.stringContaining("Server 1 was created"),
    }),
  );
});

test("ensure-hetzner-server reports uncertain on 5xx, refuses redirects and keeps 4xx certain", async () => {
  const input = {
    name: "web-1",
    serverType: "cpx22",
    image: "ubuntu-24.04",
    location: "nbg1",
    sshKeys: ["ops"],
    userData: "#cloud-config\n",
  };
  const uncertain = await run("ensure-hetzner-server", {
    ...input,
    name: "fail500-1",
  });
  expect(uncertain.output).toMatchObject(
    failed("RequestUncertain", {
      status: 500,
      reason: expect.stringContaining("It can have happened"),
    }),
  );
  expect(state.servers.size).toBe(1);

  const noKeys = await run("ensure-hetzner-server", { ...input, sshKeys: [] });
  expect(noKeys.output).toMatchObject({
    _tag: "InvalidAbilityInput",
    issue: expect.stringContaining("sshKeys"),
  });
  const apiError = await run("ensure-hetzner-server", {
    ...input,
    sshKeys: ["missing-key"],
  });
  expect(apiError.output).toMatchObject(
    failed("RequestFailed", {
      status: 422,
      reason: expect.stringContaining("SSH key not found: missing-key"),
    }),
  );

  let trapHits = 0;
  const trap = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      trapHits += 1;
      return new Response("no");
    },
  });
  try {
    state.redirect = true;
    state.trapUrl = `${new URL(trap.url).origin}/steal`;
    const redirected = await run("ensure-hetzner-server", {
      ...input,
      name: "redirect-1",
    });
    expect(redirected.output).toMatchObject(
      failed("RequestUncertain", {
        status: 302,
        reason: expect.stringContaining("redirect"),
      }),
    );
    expect(trapHits).toBe(0);
  } finally {
    void trap.stop(true);
  }
});

test("delete-hetzner-server checks name and id, keeps a protected server, and waits for the server to be gone", async () => {
  seed({ id: 7, name: "bye" });
  const mismatch = await run("delete-hetzner-server", {
    name: "other",
    id: 7,
  });
  expect(mismatch.output).toMatchObject(
    failed("RequestFailed", {
      reason: expect.stringContaining("has the name bye, and not other"),
    }),
  );
  expect(state.servers.has(7)).toBe(true);
  const missing = await run("delete-hetzner-server", { name: "bye", id: 999 });
  expect(missing.output).toMatchObject(
    failed("RequestFailed", {
      reason: expect.stringContaining("server not found"),
    }),
  );

  seed({ id: 8, name: "keep", deleteProtection: true });
  const kept = await run("delete-hetzner-server", { name: "keep", id: 8 });
  expect(kept.output).toMatchObject(
    failed("RequestFailed", {
      status: 423,
      reason: expect.stringContaining("server deletion is protected"),
    }),
  );
  expect(state.servers.has(8)).toBe(true);

  state.failDelete = true;
  const uncertain = await run("delete-hetzner-server", { name: "bye", id: 7 });
  expect(uncertain.output).toMatchObject(
    failed("RequestUncertain", {
      status: 500,
      reason: expect.stringContaining("It can have happened"),
    }),
  );
  expect(state.servers.has(7)).toBe(true);
  state.failDelete = false;

  const removed = await run("delete-hetzner-server", { name: "bye", id: 7 });
  expect(removed.exitCode).toBe(0);
  expect(removed.output).toEqual({ id: 7, name: "bye", deleted: true });
  expect(state.servers.has(7)).toBe(false);
  expect(state.lookTimes.length).toBeGreaterThanOrEqual(2);
  const [firstLook, secondLook] = state.lookTimes;
  expect((secondLook ?? 0) - (firstLook ?? 0)).toBeGreaterThanOrEqual(900);
});

test("delete-hetzner-server reports uncertain with the id after the delete was accepted", async () => {
  seed({ id: 21, name: "lookfail" });
  state.failGet = true;
  const look = await run("delete-hetzner-server", { name: "lookfail", id: 21 });
  expect(look.output).toMatchObject(
    failed("RequestUncertain", {
      reason: expect.stringContaining("21"),
    }),
  );
  state.failGet = false;
  state = emptyState();
  seed({ id: 22, name: "never" });
  state.neverGone = true;
  const stuck = await run("delete-hetzner-server", {
    name: "never",
    id: 22,
    timeoutSeconds: 2,
  });
  expect(stuck.output).toMatchObject(
    failed("RequestUncertain", {
      reason: expect.stringContaining("22"),
    }),
  );
}, 30_000);

test("a secret is required and hidden in errors, and a busy service is an error", async () => {
  const missing = await run(
    "read-hetzner-servers",
    {},
    {
      HETZNER_API_TOKEN: "",
    },
  );
  expect(missing.output).toMatchObject(
    failed("SecretMissing", {
      reason: expect.stringContaining("HETZNER_API_TOKEN"),
    }),
  );
  const wrong = "wrong-hetzner-token-12345";
  const denied = await run(
    "read-hetzner-servers",
    {},
    { HETZNER_API_TOKEN: wrong },
  );
  expect(denied.output).toMatchObject(
    failed("RequestFailed", {
      status: 401,
      reason: expect.stringContaining("<redacted>"),
    }),
  );
  expect(denied.text).not.toContain(wrong);

  state.rateLimit = true;
  const limited = await run("read-hetzner-servers", {});
  expect(limited.output).toMatchObject(
    failed("RequestFailed", {
      status: 429,
      reason: expect.stringContaining("HTTP 429"),
    }),
  );
});
