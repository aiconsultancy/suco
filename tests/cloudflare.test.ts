import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
const PurgeBody = Schema.Struct({
  files: Schema.String.pipe(Schema.Array, Schema.optionalKey),
});

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

const TOKEN = "cf-token-secret-1234567890";
const ZONE_EXAMPLE = "023e105f4ecef8ad9ca31a8372d0c353";
const ZONE_PAUSED = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

interface StoredZone {
  readonly id: string;
  readonly name: string;
  readonly status?: string;
  readonly paused: boolean;
  readonly name_servers: ReadonlyArray<string>;
}

interface StoredRecord {
  readonly id: string;
  readonly zone_id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
  priority?: number;
  comment?: string;
  readonly tags?: ReadonlyArray<string>;
  readonly settings?: Readonly<Record<string, boolean>>;
}

const envelope = (
  result: unknown,
  options: {
    readonly success?: boolean;
    readonly errors?: ReadonlyArray<{
      readonly code: number;
      readonly message: string;
    }>;
    readonly result_info?: {
      readonly page: number;
      readonly per_page: number;
      readonly count: number;
      readonly total_count: number;
      readonly total_pages: number;
    };
    readonly status?: number;
  } = {},
) =>
  Response.json(
    {
      success: options.success ?? true,
      errors: options.errors ?? [],
      messages: [],
      result,
      ...(options.result_info === undefined
        ? {}
        : { result_info: options.result_info }),
    },
    { status: options.status ?? 200 },
  );

let home = "";
let apiUrl = "";
let stopApi: () => void = () => {};
let zones: Array<StoredZone> = [];
let records: Array<StoredRecord> = [];
let nextId = 1;
let lastPatchBody: Record<string, unknown> | undefined;
let purgedBatches: Array<{
  readonly zoneId: string;
  readonly files: ReadonlyArray<string>;
}> = [];
let failMode:
  | "none"
  | "echo-token"
  | "non-json"
  | "redirect"
  | "ok-false"
  | "missing-page-info"
  | "partial-purge"
  | "wrong-delete-id"
  | "corrupt-write" = "none";

const resetState = () => {
  failMode = "none";
  nextId = 1;
  lastPatchBody = undefined;
  purgedBatches = [];
  zones = [
    {
      id: ZONE_EXAMPLE,
      name: "example.com",
      status: "active",
      paused: false,
      name_servers: ["bob.ns.cloudflare.com", "lola.ns.cloudflare.com"],
    },
    {
      id: ZONE_PAUSED,
      name: "staging.example.org",
      status: "active",
      paused: true,
      name_servers: ["bob.ns.cloudflare.com", "lola.ns.cloudflare.com"],
    },
    {
      id: "11111111111111111111111111111111",
      name: "nostatus.example.net",
      paused: false,
      name_servers: ["bob.ns.cloudflare.com"],
    },
  ];
  records = [
    {
      id: "rec_a_1",
      zone_id: ZONE_EXAMPLE,
      type: "A",
      name: "example.com",
      content: "192.0.2.1",
      ttl: 1,
      proxied: true,
      comment: "keep-me",
    },
    {
      id: "rec_aaaa_1",
      zone_id: ZONE_EXAMPLE,
      type: "AAAA",
      name: "v6.example.com",
      content: "2001:db8::1",
      ttl: 300,
      proxied: false,
    },
    {
      id: "rec_txt_1",
      zone_id: ZONE_EXAMPLE,
      type: "TXT",
      name: "txt.example.com",
      content: '"v=spf1 " "-all"',
      ttl: 300,
      proxied: false,
    },
    {
      id: "rec_cname_1",
      zone_id: ZONE_EXAMPLE,
      type: "CNAME",
      name: "alias.example.com",
      content: "target.example.com",
      ttl: 1,
      proxied: false,
    },
  ];
};

const runAbility = (
  name: string,
  input: Readonly<Record<string, unknown>>,
  extraEnv: Readonly<Record<string, string | undefined>> = {},
) => {
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "",
    HOME: home,
    SUCO_DATA: "memory",
    CLOUDFLARE_API_URL: apiUrl,
    CLOUDFLARE_API_TOKEN: TOKEN,
  };
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  const proc = Bun.spawn(
    [process.execPath, MAIN, "run", name, "--input", "-"],
    {
      cwd: home,
      env,
      stdin: new TextEncoder().encode(JSON.stringify(input)),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).then(([stdout, stderr, exitCode]) => {
    const raw = exitCode === 0 ? stdout : stderr;
    const output: unknown = JSON.parse(raw);
    return { exitCode, raw, output };
  });
};

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-cloudflare-"));
  addFor(home, "cloudflare");
  resetState();

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization");

      if (failMode === "non-json") {
        return new Response("<h1>Bad Gateway</h1>", { status: 502 });
      }
      if (failMode === "redirect") {
        return new Response("", {
          status: 302,
          headers: { location: "https://evil.example/" },
        });
      }
      if (failMode === "ok-false") {
        return envelope([], {
          success: false,
          status: 200,
          errors: [{ code: 9999, message: "Internal failure" }],
        });
      }
      if (failMode === "echo-token") {
        return envelope(null, {
          success: false,
          status: 403,
          errors: [{ code: 9109, message: `Unauthorized token ${auth ?? ""}` }],
        });
      }
      if (auth !== `Bearer ${TOKEN}`) {
        return envelope(null, {
          success: false,
          status: 401,
          errors: [{ code: 10000, message: "Authentication error" }],
        });
      }

      if (req.method === "GET" && url.pathname === "/zones") {
        const name = url.searchParams.get("name");
        const status = url.searchParams.get("status");
        const page = Number(url.searchParams.get("page") ?? "1");
        const perPage = Number(url.searchParams.get("per_page") ?? "50");
        const filtered = zones.filter(
          (z) =>
            (name === null || z.name === name) &&
            (status === null || z.status === status),
        );
        const start = (page - 1) * perPage;
        const slice = filtered.slice(start, start + perPage);
        return envelope(
          slice,
          failMode === "missing-page-info"
            ? {}
            : {
                result_info: {
                  page,
                  per_page: perPage,
                  count: slice.length,
                  total_count: filtered.length,
                  total_pages: Math.max(
                    1,
                    Math.ceil(filtered.length / perPage),
                  ),
                },
              },
        );
      }

      const zoneDetail = /^\/zones\/([^/]+)$/u.exec(url.pathname);
      if (zoneDetail !== null && req.method === "GET") {
        const found = zones.find((z) => z.id === zoneDetail[1]);
        return found === undefined
          ? envelope(null, {
              success: false,
              status: 404,
              errors: [{ code: 7003, message: "Zone not found" }],
            })
          : envelope(found);
      }

      const dnsListMatch = /^\/zones\/([^/]+)\/dns_records$/u.exec(
        url.pathname,
      );
      if (dnsListMatch !== null) {
        const zoneId = dnsListMatch[1] ?? "";
        if (!zones.some((z) => z.id === zoneId)) {
          return envelope(null, {
            success: false,
            status: 404,
            errors: [{ code: 7003, message: "Could not route to zone" }],
          });
        }
        if (req.method === "GET") {
          const type = url.searchParams.get("type");
          const name = url.searchParams.get("name.exact");
          const page = Number(url.searchParams.get("page") ?? "1");
          const perPage = Number(url.searchParams.get("per_page") ?? "100");
          const filtered = records.filter(
            (r) =>
              r.zone_id === zoneId &&
              (type === null || r.type === type) &&
              (name === null || r.name === name),
          );
          const start = (page - 1) * perPage;
          const slice = filtered.slice(start, start + perPage);
          return envelope(slice, {
            result_info: {
              page,
              per_page: perPage,
              count: slice.length,
              total_count: filtered.length,
              total_pages: Math.max(1, Math.ceil(filtered.length / perPage)),
            },
          });
        }
        if (req.method === "POST") {
          const body = Schema.decodeUnknownSync(JsonObject)(await req.json());
          const created: StoredRecord = {
            id: `rec_new_${String(nextId++)}`,
            zone_id: zoneId,
            type: String(body["type"]),
            name: String(body["name"]),
            content:
              failMode === "corrupt-write"
                ? "198.51.100.254"
                : String(body["content"]),
            ttl: Number(body["ttl"] ?? 1),
            proxied: Boolean(body["proxied"] ?? false),
            ...(typeof body["priority"] === "number"
              ? { priority: body["priority"] }
              : {}),
            ...(typeof body["comment"] === "string"
              ? { comment: body["comment"] }
              : {}),
          };
          records.push(created);
          return envelope(created);
        }
      }

      const dnsItemMatch = /^\/zones\/([^/]+)\/dns_records\/([^/]+)$/u.exec(
        url.pathname,
      );
      if (dnsItemMatch !== null) {
        const zoneId = dnsItemMatch[1] ?? "";
        const recordId = dnsItemMatch[2] ?? "";
        const index = records.findIndex(
          (r) => r.zone_id === zoneId && r.id === recordId,
        );
        const found = records[index];
        if (found === undefined) {
          return envelope(null, {
            success: false,
            status: 404,
            errors: [{ code: 81044, message: "Record does not exist." }],
          });
        }
        if (req.method === "GET") {
          return envelope(found);
        }
        if (req.method === "PATCH") {
          const body = Schema.decodeUnknownSync(JsonObject)(await req.json());
          lastPatchBody = body;
          if (typeof body["content"] === "string") {
            found.content =
              failMode === "corrupt-write" ? "198.51.100.254" : body["content"];
          }
          if (typeof body["ttl"] === "number") {
            found.ttl = body["ttl"];
          }
          if (typeof body["proxied"] === "boolean") {
            found.proxied = body["proxied"];
          }
          if (typeof body["priority"] === "number") {
            found.priority = body["priority"];
          }
          if (typeof body["comment"] === "string") {
            found.comment = body["comment"];
          }
          return envelope(found);
        }
        if (req.method === "DELETE") {
          records.splice(index, 1);
          // Official Cloudflare DELETE DNS Record example has no `success` field.
          return Response.json({
            result: {
              id: failMode === "wrong-delete-id" ? "other_id" : recordId,
            },
          });
        }
      }

      const purgeMatch = /^\/zones\/([^/]+)\/purge_cache$/u.exec(url.pathname);
      if (purgeMatch !== null && req.method === "POST") {
        const zoneId = purgeMatch[1] ?? "";
        const body = Schema.decodeUnknownSync(PurgeBody)(await req.json());
        if (!Array.isArray(body.files) || body.files.length === 0) {
          return envelope(null, {
            success: false,
            status: 400,
            errors: [{ code: 1012, message: "Invalid purge request" }],
          });
        }
        if (failMode === "partial-purge") {
          return envelope(null, {
            success: false,
            errors: [{ code: 1016, message: "One address was refused" }],
          });
        }
        purgedBatches.push({ zoneId, files: body.files });
        return envelope({ id: zoneId });
      }

      return envelope(null, {
        success: false,
        status: 404,
        errors: [{ code: 7000, message: "No route for that URI" }],
      });
    },
  });

  apiUrl = `http://127.0.0.1:${String(server.port)}`;
  stopApi = () => {
    void server.stop(true);
  };
});

afterAll(() => {
  stopApi();
  rmSync(home, { recursive: true, force: true });
});

const outputOf = async (
  ability: string,
  input: Readonly<Record<string, unknown>>,
  env?: Readonly<Record<string, string | undefined>>,
) => (await runAbility(ability, input, env)).output;
const failedWith = (reason: string, more = {}) => ({
  error: {
    _tag: "RequestFailed",
    reason: expect.stringContaining(reason),
    ...more,
  },
});
const uncertainWith = (reason: string) => ({
  error: { _tag: "RequestUncertain", reason: expect.stringContaining(reason) },
});

test("read-cloudflare-zones gives each zone, and says if there are more", async () => {
  resetState();
  const nameServers = ["bob.ns.cloudflare.com", "lola.ns.cloudflare.com"];
  expect(await outputOf("read-cloudflare-zones", {})).toEqual({
    zones: [
      { name: "example.com", status: "active", paused: false, nameServers },
      {
        name: "staging.example.org",
        status: "active",
        paused: true,
        nameServers,
      },
      {
        name: "nostatus.example.net",
        paused: false,
        nameServers: ["bob.ns.cloudflare.com"],
      },
    ],
    more: false,
  });
  // Without the number of the pages, nobody knows if this is all.
  failMode = "missing-page-info";
  expect(await outputOf("read-cloudflare-zones", {})).toMatchObject(
    failedWith("result_info"),
  );
  failMode = "none";
  for (let i = 1; i <= 205; i += 1) {
    zones.push({
      id: String(i).padStart(32, "0"),
      name: `z${String(i)}.example.test`,
      status: "active",
      paused: false,
      name_servers: ["ns1.cloudflare.com"],
    });
  }
  const { zones: all, more } = Schema.decodeUnknownSync(
    Schema.Struct({
      zones: Schema.Array(Schema.Unknown),
      more: Schema.Boolean,
    }),
  )(await outputOf("read-cloudflare-zones", {}));
  expect([all.length, more]).toEqual([200, true]);
}, 60_000);

test("read-cloudflare-dns-records gives those of the one zone with this name", async () => {
  resetState();
  const read = (input: object) =>
    outputOf("read-cloudflare-dns-records", { zone: "example.com", ...input });
  expect(await read({ zone: "Example.com.", type: "A" })).toMatchObject({
    records: [{ id: "rec_a_1", content: "192.0.2.1" }],
    more: false,
  });
  expect(await read({ name: "TXT.example.com" })).toMatchObject({
    records: [{ id: "rec_txt_1" }],
  });
  expect(await read({ zone: "missing.example.com" })).toMatchObject(
    failedWith("no zone with the name missing.example.com"),
  );
  // This is no name, and Cloudflare gives all zones without a filter.
  zones = zones.slice(0, 1);
  expect(await read({ zone: "a^b" })).toMatchObject(failedWith("no zone"));
  zones = [...zones, ...zones.map((zone) => ({ ...zone, id: ZONE_PAUSED }))];
  expect(await read({})).toMatchObject(failedWith("more than one zone"));
}, 60_000);

const ensure = (input: Readonly<Record<string, unknown>>) =>
  outputOf("ensure-cloudflare-dns-record", { zone: "example.com", ...input });
const conflictWith = (...existing: ReadonlyArray<object>) => ({
  error: { _tag: "CloudflareConflict", existing },
});
const other = { type: "A", name: "example.com", content: "203.0.113.5" };

test("ensure-cloudflare-dns-record knows a value that Cloudflare writes in another way", async () => {
  resetState();
  records.push({
    id: "rec_cname_2",
    zone_id: ZONE_EXAMPLE,
    type: "CNAME",
    name: "city.example.com",
    content: "xn--mnchen-3ya.example",
    ttl: 1,
    proxied: false,
  });
  const before = structuredClone(records);
  for (const [type, name, content] of [
    ["CNAME", "city.example.com", "München.example."],
    ["AAAA", "V6.EXAMPLE.COM.", "2001:0db8:0000:0000:0000:0000:0000:0001"],
    ["TXT", "txt.example.com", "v=spf1 -all"],
    ["TXT", "txt.example.com", '"v=spf1 -all"'],
    ["CNAME", "alias.example.com", "TARGET.EXAMPLE.COM."],
    ["A", "example.com", "192.0.2.1"],
  ] as const) {
    expect(await ensure({ type, name, content })).toMatchObject({
      changed: false,
      record: { type },
      before: null,
    });
  }
  // In a TXT, \\065 is the letter A, and capital letters count.
  records.push({
    id: "rec_txt_2",
    zone_id: ZONE_EXAMPLE,
    type: "TXT",
    name: "code.example.com",
    content: '"\\065\\"b\\\\"',
    ttl: 1,
    proxied: false,
  });
  before.push(...records.slice(-1));
  expect(
    await ensure({ type: "TXT", name: "code.example.com", content: 'A"b\\' }),
  ).toMatchObject({ changed: false });
  expect(
    await ensure({ type: "TXT", name: "code.example.com", content: '065"b\\' }),
  ).toMatchObject(conflictWith({ id: "rec_txt_2" }));
  expect(
    await ensure({
      type: "TXT",
      name: "txt.example.com",
      content: "V=SPF1 -ALL",
    }),
  ).toMatchObject(conflictWith({ id: "rec_txt_1", type: "TXT" }));
  expect(records).toEqual(before);
}, 60_000);

test("ensure-cloudflare-dns-record changes nothing if the name has another record", async () => {
  resetState();
  records.push({
    id: "rec_ns_1",
    zone_id: ZONE_EXAMPLE,
    type: "NS",
    name: "sub.example.com",
    content: "ns1.example.net",
    ttl: 300,
    proxied: false,
  });
  const before = structuredClone(records);
  const a = { id: "rec_a_1", type: "A", content: "192.0.2.1" };
  const cname = { id: "rec_cname_1", type: "CNAME" };
  for (const [input, existing] of [
    [other, a],
    [{ ...other, ttl: 300, content: "192.0.2.1" }, a],
    [{ ...other, type: "CNAME", content: "x.example" }, a],
    [{ ...other, name: "alias.example.com" }, cname],
    [{ ...other, name: "alias.example.com", beside: true }, cname],
    [{ ...other, type: "TXT", name: "sub.example.com" }, { id: "rec_ns_1" }],
  ] as const) {
    expect(await ensure(input)).toMatchObject(conflictWith(existing));
  }
  // Cloudflare would put the zone behind the first two, and nobody has looked there.
  for (const name of ["www", "@", "www.example.org", "notexample.com"]) {
    expect(await ensure({ ...other, name })).toMatchObject(
      failedWith("Give the whole name, such as www.example.com"),
    );
  }
  // An address is no name. A part of it would be left out, and then this is another record.
  for (const wrong of [
    { name: "new.example.com/a.example.com" },
    { name: "new.example.com?a.example.com" },
    { zone: "example.com/a" },
    { zone: "example%2ecom" },
  ]) {
    expect(await ensure({ ...other, ...wrong })).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }
  // The same for the target of a record.
  expect(
    await ensure({
      type: "CNAME",
      name: "alias.example.com",
      content: "target.example.com/a",
    }),
  ).toMatchObject(conflictWith(cname));
  for (const wrong of [{ replaces: "rec_gone" }, { replaces: "rec_txt_1" }]) {
    expect(await ensure({ ...other, ...wrong })).toMatchObject(
      failedWith("has no A record with the id"),
    );
  }
  for (const type of ["SRV", "CAA"]) {
    expect(await ensure({ ...other, type })).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }
  expect(records).toEqual(before);
}, 60_000);

test("ensure-cloudflare-dns-record makes a record, one more, or changes only what the caller gave", async () => {
  resetState();
  const mail = { type: "MX", name: "Example.com", content: "mail.example.com" };
  expect(await ensure({ ...mail, priority: 10 })).toMatchObject({
    changed: true,
    record: { name: "example.com", priority: 10, ttl: 1 },
    before: null,
  });
  expect(await ensure({ ...mail, priority: 10 })).toMatchObject({
    changed: false,
  });
  expect(await ensure({ ...other, beside: true })).toMatchObject({
    changed: true,
    record: { content: "203.0.113.5" },
    before: null,
  });
  expect(records.filter(({ type }) => type === "A")).toHaveLength(2);

  const change = { ...other, content: "203.0.113.99", replaces: "rec_a_1" };
  expect(await ensure(change)).toMatchObject({
    changed: true,
    before: { id: "rec_a_1", content: "192.0.2.1", comment: "keep-me" },
    record: { id: "rec_a_1", content: "203.0.113.99", comment: "keep-me" },
  });
  expect(lastPatchBody).toEqual({ content: "203.0.113.99" });
  expect(await ensure(change)).toMatchObject({ changed: false });
  expect(await ensure({ ...change, proxied: false })).toMatchObject({
    changed: true,
    record: { proxied: false },
  });

  failMode = "corrupt-write";
  const wrong = uncertainWith("198.51.100.254");
  expect(await ensure({ ...other, name: "new.example.com" })).toMatchObject(
    wrong,
  );
  expect(await ensure({ ...change, content: "203.0.113.7" })).toMatchObject(
    wrong,
  );
}, 60_000);

test("delete-cloudflare-dns-record gives the record as it was, and checks the id", async () => {
  resetState();
  // Suco does not know these fields, but somebody needs them to make the record again.
  records = records.map((one) =>
    one.id === "rec_txt_1"
      ? { ...one, tags: ["owner:mail"], settings: { ipv4_only: true } }
      : one,
  );
  const remove = (recordId: string) =>
    outputOf("delete-cloudflare-dns-record", { zone: "example.com", recordId });
  expect(await remove("rec_txt_1")).toEqual({
    before: {
      id: "rec_txt_1",
      zone_id: ZONE_EXAMPLE,
      type: "TXT",
      name: "txt.example.com",
      content: '"v=spf1 " "-all"',
      ttl: 300,
      proxied: false,
      tags: ["owner:mail"],
      settings: { ipv4_only: true },
    },
  });
  expect(await remove("rec_txt_1")).toMatchObject(
    failedWith("Record does not exist", { status: 404 }),
  );
  expect(await remove("../../x")).toMatchObject({
    _tag: "InvalidAbilityInput",
  });
  failMode = "wrong-delete-id";
  expect(await remove("rec_aaaa_1")).toMatchObject(uncertainWith("other_id"));
}, 60_000);

test("purge-cloudflare-cache asks only for addresses of the zone", async () => {
  resetState();
  const purge = (...urls: ReadonlyArray<string>) =>
    outputOf("purge-cloudflare-cache", { zone: "example.com", urls });
  const good = ["https://example.com/a.css", "https://CDN.example.com/b.js"];
  expect(await purge(...good)).toEqual({ requested: good });
  const sent = [{ zoneId: ZONE_EXAMPLE, files: good }];
  expect(purgedBatches).toEqual(sent);
  for (const url of [
    "https://other.example.org/x.js",
    "https://notexample.com/",
    "https://example.com@evil.example/",
    "https://%",
  ]) {
    expect(await purge(...good, url)).toMatchObject(
      failedWith(`${url} is not in example.com`),
    );
  }
  expect(purgedBatches).toEqual(sent);
  failMode = "partial-purge";
  expect(await purge(...good)).toMatchObject(
    uncertainWith("One address was refused"),
  );
}, 60_000);

test("an error has the words of Cloudflare, and never the token", async () => {
  resetState();
  const read = () => runAbility("read-cloudflare-zones", {});
  failMode = "echo-token";
  const { raw, output } = await read();
  expect(output).toMatchObject(
    failedWith("Unauthorized token Bearer <redacted>", { status: 403 }),
  );
  expect(raw).not.toContain(TOKEN);
  failMode = "redirect";
  expect((await read()).output).toMatchObject(failedWith("", { status: 302 }));
  failMode = "ok-false";
  expect((await read()).output).toMatchObject(failedWith("Internal failure"));
}, 60_000);
