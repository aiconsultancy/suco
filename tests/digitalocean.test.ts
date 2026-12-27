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
const TOKEN = "digitalocean_test_token_123456";

interface Droplet {
  readonly id: number;
  readonly name: string;
  readonly size: string;
  readonly region: string;
  status: string;
  readonly ipv4: string | null;
  readonly ipv6: string | null;
  readonly tags: ReadonlyArray<string>;
  bootReads?: number | null;
  pendingDelete?: boolean;
}

interface Action {
  readonly id: number;
  readonly dropletId: number;
  readonly outcome: "completed" | "errored";
  readonly completesAfter: number;
  polls: number;
  applied: boolean;
}

interface CreateBody {
  readonly name: string;
  readonly size: string;
  readonly image: string | number;
  readonly region: string;
  readonly ssh_keys: ReadonlyArray<string | number>;
  readonly tags?: ReadonlyArray<string>;
  readonly user_data?: string;
}

interface State {
  readonly droplets: Map<number, Droplet>;
  readonly actions: Map<number, Action>;
  readonly creates: Array<CreateBody>;
  readonly pages: Array<number>;
  readonly lookTimes: Array<number>;
  nextId: number;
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
  /** Its list gives each droplet again, as when the list changes between two pages. */
  repeats: boolean;
}

const emptyState = (): State => ({
  droplets: new Map(),
  actions: new Map(),
  creates: [],
  pages: [],
  lookTimes: [],
  nextId: 1,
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
  repeats: false,
});

let state = emptyState();
let home = "";
let apiUrl = "";
let server: ReturnType<typeof Bun.serve>;

const CreateBodySchema = Schema.Struct({
  name: Schema.String,
  size: Schema.String,
  image: Schema.Union([Schema.String, Schema.Int]),
  region: Schema.String,
  ssh_keys: Schema.Array(Schema.Union([Schema.String, Schema.Int])),
  tags: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  user_data: Schema.optionalKey(Schema.String),
});

const priceOf = (size: string) => {
  if (size === "s-1vcpu-1gb") {
    return 6;
  }
  if (size === "s-2vcpu-4gb") {
    return 24;
  }
  return 12;
};

const dropletJson = (one: Droplet) => ({
  id: one.id,
  name: one.name,
  memory: 1024,
  vcpus: 1,
  disk: 25,
  locked: false,
  status: one.status,
  created_at: "2026-01-01T00:00:00Z",
  features: [],
  backup_ids: [],
  next_backup_window: null,
  snapshot_ids: [],
  image: null,
  volume_ids: [],
  size: {
    slug: one.size,
    memory: 1024,
    vcpus: 1,
    disk: 25,
    transfer: 1,
    price_monthly: priceOf(one.size),
    price_hourly: 0.00893,
    storage_type: "ssd",
    gpu_info: null,
  },
  size_slug: one.size,
  networks: {
    v4: [
      ...(one.ipv4 === null
        ? []
        : [
            {
              ip_address: one.ipv4,
              netmask: "255.255.240.0",
              gateway: "203.0.112.1",
              type: "public",
            },
          ]),
      {
        ip_address: `10.0.0.${String(one.id)}`,
        netmask: "255.255.0.0",
        gateway: null,
        type: "private",
      },
    ],
    v6:
      one.ipv6 === null
        ? []
        : [
            {
              ip_address: one.ipv6,
              netmask: 64,
              gateway: "2001:db8::1",
              type: "public",
            },
          ],
  },
  region: {
    name: "New York 3",
    slug: one.region,
    features: [],
    available: true,
    sizes: [],
  },
  tags: one.tags,
  vpc_uuid: "760e09ef-dc84-11e8-981e-3cfdfeaae000",
});

const addAction = (input: Omit<Action, "polls" | "applied">): Action => {
  const action: Action = { ...input, polls: 0, applied: false };
  state.actions.set(action.id, action);
  return action;
};

const pollAction = (action: Action) => {
  action.polls += 1;
  const finished = action.polls >= action.completesAfter;
  let status: "in-progress" | "completed" | "errored" = "in-progress";
  if (finished) {
    status = action.outcome;
    if (status === "completed" && !action.applied) {
      action.applied = true;
      const one = state.droplets.get(action.dropletId);
      if (one !== undefined) {
        one.status = "active";
      }
    }
  }
  return {
    id: action.id,
    status,
    type: "create",
    started_at: "2026-01-01T00:00:00Z",
    completed_at: status === "in-progress" ? null : "2026-01-01T00:00:01Z",
    resource_id: action.dropletId,
    resource_type: "droplet",
    region_slug: "nyc3",
  };
};

const bad = (status: number, id: string, message: string) =>
  Response.json({ id, message }, { status });

const makeDroplet = (
  id: number,
  body: CreateBody,
  status = "new",
): Droplet => ({
  id,
  name: body.name,
  size: body.size,
  region: body.region,
  status,
  ipv4: `203.0.113.${String(id)}`,
  ipv6: `2001:db8::${id.toString(16)}`,
  tags: body.tags ?? [],
});

const handle = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  const auth = request.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${TOKEN}`) {
    return bad(401, "unauthorized", `Unable to authenticate ${auth}`);
  }
  if (state.rateLimit) {
    return Response.json(
      { id: "too_many_requests", message: "API rate limit exceeded." },
      {
        status: 429,
        headers: {
          "ratelimit-reset": String(Math.floor(Date.now() / 1000) + 90),
        },
      },
    );
  }
  if (state.redirect && request.method === "POST" && parts[1] === "droplets") {
    return new Response(null, {
      status: 302,
      headers: { location: state.trapUrl },
    });
  }
  if (parts[1] === "droplets" && parts.length === 2) {
    if (request.method === "GET") {
      const page = Number(url.searchParams.get("page") ?? "1");
      const perPage = Number(url.searchParams.get("per_page") ?? "20");
      state.pages.push(page);
      if (state.watching) {
        state.lookTimes.push(Date.now());
      }
      const wanted = url.searchParams.get("name");
      const all = [...state.droplets.values()]
        .filter(
          (s) =>
            wanted === null || s.name.toLowerCase() === wanted.toLowerCase(),
        )
        .toSorted((a, b) => a.id - b.id)
        .flatMap((one) => (state.repeats ? [one, one] : [one]));
      const start = (page - 1) * perPage;
      const pageDroplets = all.slice(start, start + perPage);
      for (const one of pageDroplets) {
        if (one.pendingDelete === true) {
          state.droplets.delete(one.id);
        }
      }
      const next = start + perPage < all.length ? page + 1 : null;
      return Response.json({
        droplets: pageDroplets.map(dropletJson),
        links: {
          pages: {
            first: `${apiUrl}/droplets?page=1&per_page=${String(perPage)}`,
            ...(next === null
              ? {}
              : {
                  next: `${apiUrl}/droplets?page=${String(next)}&per_page=${String(perPage)}`,
                }),
          },
        },
        meta: { total: all.length },
      });
    }
    if (request.method === "POST") {
      const body = Schema.decodeUnknownSync(CreateBodySchema)(
        await request.json(),
      );
      if (body.ssh_keys.includes("missing-key")) {
        return bad(
          422,
          "unprocessable_entity",
          "SSH key with fingerprint missing-key not found",
        );
      }
      if (body.name.startsWith("fail500-")) {
        const id = state.nextId++;
        state.droplets.set(id, makeDroplet(id, body));
        return bad(500, "server_error", "backend failed");
      }
      state.creates.push(body);
      const id = state.nextId++;
      const created = makeDroplet(id, body);
      state.droplets.set(id, created);
      if (body.name === state.raceName) {
        const otherId = state.nextId++;
        state.droplets.set(otherId, makeDroplet(otherId, body, "active"));
      }
      const slow = body.name.startsWith("slow-");
      const broken = body.name.startsWith("broken-");
      let completesAfter = 2;
      if (slow) {
        completesAfter = 1_000_000;
      } else if (broken || body.name === state.raceName) {
        completesAfter = 1;
      }
      const action = addAction({
        id: state.nextActionId++,
        dropletId: id,
        outcome: broken ? "errored" : "completed",
        completesAfter,
      });
      return Response.json(
        {
          droplet: dropletJson(created),
          links: {
            actions: [
              {
                id: action.id,
                rel: "create",
                href: `${apiUrl}/droplets/${String(id)}/actions/${String(action.id)}`,
              },
            ],
          },
        },
        { status: 202 },
      );
    }
  }
  if (parts[1] === "droplets" && parts[3] === "actions") {
    if (state.failPoll) {
      return bad(500, "server_error", "backend failed");
    }
    const dropletId = Number(parts[2]);
    const action = state.actions.get(Number(parts[4]));
    if (action === undefined || action.dropletId !== dropletId) {
      return bad(
        404,
        "not_found",
        "The resource you were accessing could not be found.",
      );
    }
    return Response.json({ action: pollAction(action) });
  }
  if (parts[1] === "droplets" && parts.length === 3) {
    const id = Number(parts[2]);
    const one = state.droplets.get(id);
    if (request.method === "GET") {
      if (state.watching) {
        state.lookTimes.push(Date.now());
      }
      if (one === undefined) {
        return bad(
          404,
          "not_found",
          "The resource you were accessing could not be found.",
        );
      }
      if (state.failGet && one.pendingDelete === true) {
        return bad(500, "server_error", "backend failed");
      }
      if (
        one.status === "new" &&
        one.bootReads !== undefined &&
        one.bootReads !== null
      ) {
        if (one.bootReads <= 0) {
          one.status = "active";
        } else {
          one.bootReads -= 1;
        }
      }
      const gone = one.pendingDelete === true && !state.neverGone;
      const response = Response.json({ droplet: dropletJson(one) });
      if (gone) {
        state.droplets.delete(one.id);
      }
      return response;
    }
    if (request.method === "DELETE") {
      if (state.failDelete) {
        return bad(500, "server_error", "backend failed");
      }
      if (one === undefined) {
        return bad(
          404,
          "not_found",
          "The resource you were accessing could not be found.",
        );
      }
      one.pendingDelete = true;
      state.watching = true;
      return new Response(null, { status: 204 });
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
      DIGITALOCEAN_API_URL: apiUrl,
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
    DIGITALOCEAN_API_TOKEN: TOKEN,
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

const seed = (one: Partial<Droplet> & { readonly name: string }) => {
  const id = one.id ?? state.nextId++;
  if (one.id !== undefined) {
    state.nextId = Math.max(state.nextId, id + 1);
  }
  const created: Droplet = {
    id,
    name: one.name,
    size: one.size ?? "s-1vcpu-1gb",
    region: one.region ?? "nyc3",
    status: one.status ?? "active",
    ipv4: one.ipv4 === undefined ? `203.0.113.${String(id)}` : one.ipv4,
    ipv6: one.ipv6 === undefined ? `2001:db8::${String(id)}` : one.ipv6,
    tags: one.tags ?? [],
    ...(one.bootReads === undefined ? {} : { bootReads: one.bootReads }),
  };
  state.droplets.set(id, created);
  return created;
};

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-digitalocean-"));
  addFor(home, "digitalocean");
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
  apiUrl = `${new URL(server.url).origin}/v2`;
});

afterAll(() => {
  void server.stop(true);
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  state = emptyState();
});

test("read-digitalocean-droplets reads all pages, prices and addresses", async () => {
  seed({ id: 1, name: "d-1", tags: ["web", "env:prod"] });
  seed({ id: 2, name: "d-2", ipv4: null, ipv6: null, size: "s-2vcpu-4gb" });
  for (let id = 3; id <= 51; id++) {
    seed({ id, name: `d-${String(id)}` });
  }
  state.nextId = 1000;
  const result = await run("read-digitalocean-droplets", {});
  expect(result.exitCode).toBe(0);
  expect(result.output).toMatchObject({ more: false });
  const decoded = Schema.decodeUnknownSync(
    Schema.Struct({
      droplets: Schema.Array(Schema.Unknown),
      more: Schema.Boolean,
    }),
  )(result.output);
  expect(decoded.droplets).toHaveLength(51);
  expect(decoded.droplets[0]).toMatchObject({
    id: 1,
    name: "d-1",
    status: "active",
    size: "s-1vcpu-1gb",
    region: "nyc3",
    ipv4: "203.0.113.1",
    ipv6: "2001:db8::1",
    tags: ["web", "env:prod"],
    priceMonthly: 6,
  });
  expect(decoded.droplets[1]).toMatchObject({
    id: 2,
    name: "d-2",
    ipv4: null,
    ipv6: null,
    size: "s-2vcpu-4gb",
    priceMonthly: 24,
  });
  expect(state.pages).toEqual([1]);
});

test("read reports more true with per_page 200, and ensure finds a name in an account with many droplets", async () => {
  for (let id = 1; id <= 201; id++) {
    seed({ id, name: `m-${String(id)}` });
  }
  state.nextId = 500;
  const read = await run("read-digitalocean-droplets", {});
  expect(read.exitCode).toBe(0);
  expect(read.output).toMatchObject({ more: true });
  const decoded = Schema.decodeUnknownSync(
    Schema.Struct({
      droplets: Schema.Array(Schema.Unknown),
      more: Schema.Boolean,
    }),
  )(read.output);
  expect(decoded.droplets).toHaveLength(200);
  expect(state.pages).toEqual([1, 2]);
  const input = {
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [289794],
    timeoutSeconds: 5,
  };
  const last = await run("ensure-digitalocean-droplet", {
    ...input,
    name: "m-201",
  });
  expect(last.output).toMatchObject({ changed: false, droplet: { id: 201 } });
  expect(state.creates).toHaveLength(0);
});

test("ensure-digitalocean-droplet creates once, waits, requires keys and compares exact names", async () => {
  const noKeys = await run("ensure-digitalocean-droplet", {
    name: "web-1",
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
  });
  expect(noKeys.output).toMatchObject({
    _tag: "InvalidAbilityInput",
    issue: expect.stringContaining("sshKeys"),
  });
  const emptyKeys = await run("ensure-digitalocean-droplet", {
    name: "web-1",
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [],
  });
  expect(emptyKeys.output).toMatchObject({
    _tag: "InvalidAbilityInput",
    issue: expect.stringContaining("sshKeys"),
  });
  const input = {
    name: "web-1",
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [289794, "3b:16:e4:bf:8b:00:8b:b8:59:8c:a9:d3:f0:19:fa:45"],
    tags: ["env:prod", "web"],
    userData: "#cloud-config\n",
    timeoutSeconds: 5,
  };
  const first = await run("ensure-digitalocean-droplet", input);
  expect(first.exitCode).toBe(0);
  expect(first.output).toMatchObject({
    changed: true,
    sizeMatches: true,
    droplet: {
      id: 1,
      name: "web-1",
      status: "active",
      size: "s-1vcpu-1gb",
      region: "nyc3",
      ipv4: "203.0.113.1",
      ipv6: "2001:db8::1",
      tags: ["env:prod", "web"],
      priceMonthly: 6,
    },
  });
  expect(state.creates).toEqual([
    {
      name: "web-1",
      size: "s-1vcpu-1gb",
      image: "ubuntu-24-04-x64",
      region: "nyc3",
      ssh_keys: [289794, "3b:16:e4:bf:8b:00:8b:b8:59:8c:a9:d3:f0:19:fa:45"],
      tags: ["env:prod", "web"],
      user_data: "#cloud-config\n",
    },
  ]);
  const second = await run("ensure-digitalocean-droplet", input);
  expect(second.output).toMatchObject({
    changed: false,
    sizeMatches: true,
    droplet: { id: 1, name: "web-1" },
  });
  expect(state.creates).toHaveLength(1);

  seed({ id: 50, name: "web-2", size: "s-2vcpu-4gb" });
  const otherSize = await run("ensure-digitalocean-droplet", {
    ...input,
    name: "web-2",
  });
  expect(otherSize.output).toMatchObject({
    changed: false,
    sizeMatches: false,
    droplet: { id: 50, name: "web-2", size: "s-2vcpu-4gb" },
  });

  seed({ id: 60, name: "WEB" });
  const caseDiff = await run("ensure-digitalocean-droplet", {
    ...input,
    name: "web",
  });
  expect(caseDiff.output).toMatchObject({
    changed: true,
    droplet: { name: "web", size: "s-1vcpu-1gb" },
  });
  expect(state.droplets.size).toBe(4);
}, 20_000);

test("a droplet that is in the list again is not a second one", async () => {
  state.repeats = true;
  seed({ id: 70, name: "web-1" });
  const found = await run("ensure-digitalocean-droplet", {
    name: "web-1",
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [289794],
  });
  expect(found.output).toMatchObject({ changed: false, droplet: { id: 70 } });
});

test("ensure-digitalocean-droplet fails when two droplets share the name before or after create", async () => {
  seed({ id: 70, name: "twin" });
  seed({ id: 71, name: "twin" });
  const conflict = await run("ensure-digitalocean-droplet", {
    name: "twin",
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [289794],
  });
  expect(conflict.output).toMatchObject(
    failed("DigitalOceanNameConflict", { ids: [70, 71] }),
  );
  expect(state.creates).toHaveLength(0);

  state = emptyState();
  state.raceName = "race-1";
  const raced = await run("ensure-digitalocean-droplet", {
    name: "race-1",
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [289794],
  });
  expect(raced.output).toMatchObject(
    failed("DigitalOceanNameConflict", {
      ids: [1, 2],
      reason: expect.stringContaining("Nothing was deleted"),
    }),
  );
  expect(state.droplets.size).toBe(2);
});

test("ensure-digitalocean-droplet waits for an existing new droplet and reports action and API failures", async () => {
  seed({ id: 40, name: "booting", status: "new", bootReads: 1 });
  const booted = await run("ensure-digitalocean-droplet", {
    name: "booting",
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [289794],
    timeoutSeconds: 5,
  });
  expect(booted.output).toMatchObject({
    changed: false,
    sizeMatches: true,
    droplet: { id: 40, name: "booting", status: "active" },
  });

  const base = {
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [289794],
    timeoutSeconds: 1,
  };
  const broken = await run("ensure-digitalocean-droplet", {
    ...base,
    name: "broken-1",
  });
  const brokenId = [...state.droplets.values()].find(
    (s) => s.name === "broken-1",
  )?.id;
  expect(broken.output).toMatchObject(
    failed("RequestUncertain", {
      reason: expect.stringContaining(
        `Droplet ${String(brokenId)} was created`,
      ),
    }),
  );
  const slow = await run("ensure-digitalocean-droplet", {
    ...base,
    name: "slow-1",
  });
  const slowId = [...state.droplets.values()].find(
    (s) => s.name === "slow-1",
  )?.id;
  expect(slow.output).toMatchObject(
    failed("RequestUncertain", {
      reason: expect.stringContaining(`Droplet ${String(slowId)} was created`),
    }),
  );
  const apiError = await run("ensure-digitalocean-droplet", {
    ...base,
    name: "web-1",
    sshKeys: ["missing-key"],
  });
  expect(apiError.output).toMatchObject(
    failed("RequestFailed", {
      status: 422,
      reason: expect.stringContaining(
        "SSH key with fingerprint missing-key not found",
      ),
    }),
  );
});

test("ensure-digitalocean-droplet reports uncertain with the id when waiting after create fails", async () => {
  state.failPoll = true;
  const result = await run("ensure-digitalocean-droplet", {
    name: "poll-fail",
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [289794],
    timeoutSeconds: 5,
  });
  expect(result.output).toMatchObject(
    failed("RequestUncertain", {
      reason: expect.stringContaining("Droplet 1 was created"),
    }),
  );
});

test("ensure-digitalocean-droplet reports uncertain on 5xx and refuses redirects", async () => {
  const input = {
    name: "web-1",
    size: "s-1vcpu-1gb",
    image: "ubuntu-24-04-x64",
    region: "nyc3",
    sshKeys: [289794],
    userData: "#cloud-config\n",
  };
  const uncertain = await run("ensure-digitalocean-droplet", {
    ...input,
    name: "fail500-1",
  });
  expect(uncertain.output).toMatchObject(
    failed("RequestUncertain", {
      status: 500,
      reason: expect.stringContaining("It can have happened"),
    }),
  );
  expect(state.droplets.size).toBe(1);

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
    const redirected = await run("ensure-digitalocean-droplet", {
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

test("delete-digitalocean-droplet needs matching name and id, reports uncertain on 5xx and waits for the droplet to be gone", async () => {
  seed({ id: 7, name: "bye" });
  const mismatch = await run("delete-digitalocean-droplet", {
    name: "other",
    id: 7,
  });
  expect(mismatch.output).toMatchObject(
    failed("RequestFailed", {
      reason: expect.stringContaining("has the name bye, and not other"),
    }),
  );
  expect(state.droplets.has(7)).toBe(true);
  const missing = await run("delete-digitalocean-droplet", {
    name: "bye",
    id: 999,
  });
  expect(missing.output).toMatchObject(
    failed("RequestFailed", {
      reason: expect.stringContaining("could not be found"),
    }),
  );

  state.failDelete = true;
  const uncertain = await run("delete-digitalocean-droplet", {
    name: "bye",
    id: 7,
  });
  expect(uncertain.output).toMatchObject(
    failed("RequestUncertain", {
      status: 500,
      reason: expect.stringContaining("It can have happened"),
    }),
  );
  expect(state.droplets.has(7)).toBe(true);
  state.failDelete = false;
  state.watching = false;

  const removed = await run("delete-digitalocean-droplet", {
    name: "bye",
    id: 7,
  });
  expect(removed.exitCode).toBe(0);
  expect(removed.output).toEqual({ id: 7, name: "bye", deleted: true });
  expect(state.droplets.has(7)).toBe(false);
  expect(state.lookTimes.length).toBeGreaterThanOrEqual(2);
  const [firstLook, secondLook] = state.lookTimes;
  expect((secondLook ?? 0) - (firstLook ?? 0)).toBeGreaterThanOrEqual(900);
});

test("delete-digitalocean-droplet reports uncertain with the id after the delete was accepted", async () => {
  seed({ id: 21, name: "lookfail" });
  state.failGet = true;
  const look = await run("delete-digitalocean-droplet", {
    name: "lookfail",
    id: 21,
  });
  expect(look.output).toMatchObject(
    failed("RequestUncertain", {
      reason: expect.stringContaining("21"),
    }),
  );
  state.failGet = false;
  state = emptyState();
  seed({ id: 22, name: "never" });
  state.neverGone = true;
  const stuck = await run("delete-digitalocean-droplet", {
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
    "read-digitalocean-droplets",
    {},
    {
      DIGITALOCEAN_API_TOKEN: "",
    },
  );
  expect(missing.output).toMatchObject(
    failed("SecretMissing", {
      reason: expect.stringContaining("DIGITALOCEAN_API_TOKEN"),
    }),
  );
  const wrong = "wrong-digitalocean-token-12345";
  const denied = await run(
    "read-digitalocean-droplets",
    {},
    { DIGITALOCEAN_API_TOKEN: wrong },
  );
  expect(denied.output).toMatchObject(
    failed("RequestFailed", {
      status: 401,
      reason: expect.stringContaining("<redacted>"),
    }),
  );
  expect(denied.text).not.toContain(wrong);

  state.rateLimit = true;
  const limited = await run("read-digitalocean-droplets", {});
  expect(limited.output).toMatchObject(
    failed("RequestFailed", {
      status: 429,
      reason: expect.stringContaining("HTTP 429"),
    }),
  );
});
