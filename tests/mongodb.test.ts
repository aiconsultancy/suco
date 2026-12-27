import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";
import type { World } from "./fixtures/mongosh.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

const ADDRESS = "mongodb://reader:pass-of-nobody@127.0.0.1:27017/shop";
const FAKE = fileURLToPath(new URL("fixtures/mongosh.ts", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "suco-mongodb-"));
beforeAll(() => {
  addFor(home, "mongodb");
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const Line = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);
type Input = Readonly<Record<string, unknown>>;
/** The imitation of `mongosh`, with this database. */
const inWorld = (world: World, address = ADDRESS) => {
  const folder = mkdtempSync(join(home, "world-"));
  const file = join(folder, "world.json");
  const program = join(folder, "mongosh");
  writeFileSync(file, JSON.stringify(world));
  writeFileSync(
    program,
    `#!/bin/sh\nexec '${process.execPath}' '${FAKE}' '${file}' "$@"\n`,
  );
  chmodSync(program, 0o755);
  const env = {
    PATH: `${folder}:${process.env["PATH"] ?? ""}`,
    SUCO_MONGODB: address,
  };
  return {
    run: async (name: string, input: Input, suco = here, speed = 1) =>
      (await runAbility(name, input, { folder: home, env, speed }, suco))
        .output,
    /** What `mongosh` got. */
    log: () =>
      existsSync(`${file}.log`)
        ? readFileSync(`${file}.log`, "utf8")
            .trim()
            .split("\n")
            .map((line) => Schema.decodeSync(Line)(line))
        : [],
  };
};
const failure = (reason: unknown) => ({
  error: { _tag: "MongodbFailed", reason },
});

const ORDERS = [
  {
    _id: { $oid: "65a000000000000000000001" },
    number: { $numberLong: "9007199254740993" },
    small: { $numberLong: "42" },
    at: { $date: "2026-01-15T10:30:00.000Z" },
    customer: { name: "Ada", tier: null },
    tags: ["web", 7],
  },
  { _id: "a-text", customer: { name: "Bob" } },
];
const SHOP: World = {
  collections: {
    orders: { documents: ORDERS },
    open_orders: { type: "view", documents: ORDERS },
    "system.views": {},
  },
};

test("read-mongodb-schema lists the collections, and nobody else sees the address", async () => {
  const { run, log } = inWorld(SHOP);
  expect(await run("read-mongodb-schema", {}, asProgram)).toEqual({
    collections: [
      { name: "open_orders", kind: "view" },
      { name: "orders", kind: "collection" },
    ],
    more: false,
  });
  const [start, connected] = log();
  expect(connected).toEqual({ address: ADDRESS });
  // It would write a log there, and tell MongoDB how somebody uses it.
  expect(start).toMatchObject({ HOME: "/dev/null", SUCO_MONGODB: null });
  expect(start?.["args"]).toEqual([
    "--nodb",
    "--norc",
    "--quiet",
    "--eval",
    expect.not.stringContaining("pass-of-nobody"),
  ]);
});

test("read-mongodb-schema gives the fields of a collection with their types, and no value", async () => {
  const { run, log } = inWorld(SHOP);
  const details = {
    documents: 2,
    indexes: [{ v: 2, key: { _id: 1 }, name: "_id_" }],
    sampled: 2,
    fields: [
      { path: "_id", types: ["ObjectId", "String"], found: 2 },
      { path: "customer", types: ["Object"], found: 2 },
      { path: "customer.name", types: ["String"], found: 2 },
      { path: "number", types: ["Long"], found: 1 },
      { path: "small", types: ["Long"], found: 1 },
      { path: "at", types: ["Date"], found: 1 },
      { path: "customer.tier", types: ["Null"], found: 1 },
      { path: "tags", types: ["Array"], found: 1 },
      { path: "tags[]", types: ["String", "Number"], found: 1 },
    ],
  };
  expect(await run("read-mongodb-schema", { collection: "orders" })).toEqual({
    collections: [{ name: "orders", kind: "collection" }],
    details,
    more: false,
  });
  expect(log().at(-1)).toMatchObject({ maxTimeMS: 30_000 });
  // To count what a view has, MongoDB would have to run it. It has no indexes.
  expect(
    await run("read-mongodb-schema", { collection: "open_orders" }),
  ).toMatchObject({ details: { ...details, documents: null, indexes: [] } });
});

test("a document with a field `_bsontype` shows no value, and stops nobody", async () => {
  const documents = [{ _bsontype: "a secret", a: { _bsontype: "Long", b: 1 } }];
  const { run } = inWorld({ collections: { orders: { documents } } });
  const input = { collection: "orders" };
  expect(await run("read-mongodb-schema", input)).toMatchObject({
    details: {
      fields: [
        { path: "_bsontype", types: ["String"] },
        { path: "a", types: ["Object"] },
        { path: "a._bsontype", types: ["String"] },
        { path: "a.b", types: ["Number"] },
      ],
    },
  });
  expect(await run("query-mongodb", { ...input, pipeline: [] })).toMatchObject({
    documents,
  });
});

test("read-mongodb-schema says if there are more collections or fields", async () => {
  const names = Array.from({ length: 501 }, (_, at) => `c${String(at)}`);
  const all = Object.fromEntries(names.map((name) => [name, {}]));
  const wide = Object.fromEntries(names.map((name) => [name, 1]));
  const { run } = inWorld({
    collections: { ...all, wide: { documents: [wide] } },
  });
  const Lists = Schema.Struct({
    collections: Schema.Array(Schema.Unknown),
    details: Schema.optionalKey(
      Schema.Struct({ fields: Schema.Array(Schema.Unknown) }),
    ),
    more: Schema.Literal(true),
  });
  const read = async (input: Input) =>
    Schema.decodeUnknownSync(Lists)(await run("read-mongodb-schema", input));
  expect((await read({})).collections).toHaveLength(500);
  expect((await read({ collection: "wide" })).details?.fields).toHaveLength(
    500,
  );
});

test("query-mongodb keeps each value and its type, in both directions", async () => {
  const { run, log } = inWorld(SHOP);
  const $match = {
    number: { $numberLong: "9007199254740993" },
    _id: { $oid: "65a000000000000000000001" },
    at: { $lt: { $date: "2026-02-01T00:00:00.000Z" } },
  };
  const input = { collection: "orders", pipeline: [{ $match }], limit: 2 };
  const [first, second] = ORDERS;
  expect(await run("query-mongodb", input)).toEqual({
    // JSON has the small number as it is, and would lose digits of the other one.
    documents: [{ ...first, small: 42 }, second],
    more: false,
    truncated: [],
  });
  expect(log().at(-1)).toEqual({
    collection: "orders",
    pipeline: [{ $match }, { $limit: 3 }],
    maxTimeMS: 30_000,
  });
  expect(await run("query-mongodb", { ...input, limit: 1 })).toMatchObject({
    documents: [{ ...first, small: 42 }],
    more: true,
  });
});

test("a wrong value in a pipeline is not an error of the address", async () => {
  const { run } = inWorld(SHOP);
  const pipeline = [{ $match: { _id: { $oid: "65a0" } } }];
  expect(
    await run("query-mongodb", { collection: "orders", pipeline }),
  ).toMatchObject(failure("input must be a 24 character hex string"));
});

test("query-mongodb cuts a long text, and says in which field", async () => {
  // The place of the cut is inside of a character.
  const text = `a${"😀".repeat(1001)}`;
  const documents = [{ a: "short", notes: { list: [{ text }] } }, { b: text }];
  const { run } = inWorld({ collections: { orders: { documents } } });
  const input = { collection: "orders", pipeline: [] };
  const cut = `a${"😀".repeat(999)}\uFFFD`;
  expect(await run("query-mongodb", input)).toEqual({
    documents: [{ a: "short", notes: { list: [{ text: cut }] } }, { b: cut }],
    more: false,
    truncated: ["notes", "b"],
  });
});

test("query-mongodb gives a binary value as a whole, or only its size", async () => {
  const binaryOf = (bytes: number) => ({
    $binary: {
      base64: Buffer.alloc(bytes, 1).toString("base64"),
      subType: "00",
    },
  });
  const documents = [{ small: binaryOf(2000), large: { a: binaryOf(2001) } }];
  const { run } = inWorld({ collections: { orders: { documents } } });
  expect(
    await run("query-mongodb", { collection: "orders", pipeline: [] }),
  ).toEqual({
    documents: [
      { small: binaryOf(2000), large: { a: { $binary: { size: 2001 } } } },
    ],
    more: false,
    truncated: ["large"],
  });
});

test("query-mongodb says nothing of a document that is not in the answer", async () => {
  const documents = [{ a: 1 }, { b: "b".repeat(2001) }];
  const { run } = inWorld({ collections: { orders: { documents } } });
  const input = { collection: "orders", pipeline: [], limit: 1 };
  expect(await run("query-mongodb", input)).toEqual({
    documents: [{ a: 1 }],
    more: true,
    truncated: [],
  });
});

test("query-mongodb gives no more than what fits, and says it", async () => {
  const large = (length: number) => ({
    list: Array.from({ length }, () => "a".repeat(998)),
  });
  const { run } = inWorld({
    collections: {
      many: { documents: [large(20), large(20), large(20)] },
      one: { documents: [large(60)] },
    },
  });
  const read = (collection: string) =>
    run("query-mongodb", { collection, pipeline: [] });
  expect(await read("many")).toEqual({
    documents: [large(20), large(20)],
    more: true,
    truncated: [],
  });
  expect(await read("one")).toMatchObject(
    failure(expect.stringMatching(/has 6\d{4} characters.*\$project/u)),
  );
});

test("a collection that is not there is an error, and no empty list", async () => {
  const { run } = inWorld(SHOP);
  for (const [name, more] of [
    ["read-mongodb-schema", {}],
    ["query-mongodb", { pipeline: [] }],
    ["explain-mongodb-query", { pipeline: [] }],
  ] as const) {
    expect(await run(name, { collection: "order", ...more })).toMatchObject(
      failure(expect.stringContaining("no collection or view")),
    );
  }
});

test("a pipeline cannot write, and runs no JavaScript", async () => {
  const { run, log } = inWorld(SHOP);
  for (const name of ["query-mongodb", "explain-mongodb-query"]) {
    for (const stage of [{ $out: "evil" }, { $merge: { into: "evil" } }]) {
      const input = { collection: "orders", pipeline: [stage] };
      expect(await run(name, input)).toMatchObject(
        failure(expect.stringContaining("can only be the final stage")),
      );
    }
  }
  expect(log().filter((entry) => "wrote" in entry)).toEqual([]);

  const before = log().length;
  const body = { body: "function () {}", args: [], lang: "js" };
  for (const stage of [
    { $match: { $where: "true" } },
    { $project: { a: { $function: body } } },
    { $facet: { a: [{ $group: { _id: 1, a: { $accumulator: body } } }] } },
    { $project: { a: { $_internalJsEmit: { eval: "", this: "$$ROOT" } } } },
  ]) {
    const input = { collection: "orders", pipeline: [stage] };
    expect(await run("query-mongodb", input)).toMatchObject(
      failure(expect.stringContaining("no JavaScript")),
    );
  }
  expect(log()).toHaveLength(before);
  // As a text, it is only data.
  const text = [{ $match: { a: '"$function":' } }];
  expect(
    await run("query-mongodb", { collection: "orders", pipeline: text }),
  ).toMatchObject({ more: false });
});

/** The forms are from MongoDB 5 and 8, with and without shards. */
const scan = { stage: "COLLSCAN", direction: "forward" };
const found = { stage: "IXSCAN", indexName: "status_1" };
const scans = { collectionScans: 4, indexesUsed: [] };
const statsOf = (documents: number, keys: number, more = {}) => ({
  executionStats: {
    nReturned: 2,
    executionTimeMillis: documents,
    totalDocsExamined: documents,
    totalKeysExamined: keys,
    executionStages: { totalDocsExamined: 999, totalKeysExamined: 999 },
  },
  ...more,
});
const plannerOf = (winningPlan: Schema.Json) => ({
  queryPlanner: {
    winningPlan,
    rejectedPlans: [{ stage: "FETCH" }],
  },
});
const explained = async (explain: World["explain"] = {}) => {
  const { run, log } = inWorld({ ...SHOP, explain });
  const input = { collection: "orders", pipeline: [{ $match: { a: 1 } }] };
  const output = await run("explain-mongodb-query", input);
  // It is the pipeline of the caller, without a limit that he does not have.
  expect(log().at(-1)).toEqual({
    collection: "orders",
    pipeline: [{ $match: { a: 1 } }, { $match: {} }],
    maxTimeMS: 30_000,
  });
  return output;
};

test("explain-mongodb-query gives the plan, and how much each part of it read", async () => {
  const plan = { stage: "FETCH", inputStage: found };
  expect(
    await explained({
      queryPlanner: plannerOf({ queryPlan: plan, slotBasedPlan: "[1] scan" }),
      executionStats: statsOf(3, 4, plannerOf({ queryPlan: plan })),
    }),
  ).toEqual({
    plan: [plan],
    docsExamined: 3,
    keysExamined: 4,
    returned: 2,
    milliseconds: 3,
  });
  const looked = {
    $lookup: { from: "customers" },
    totalDocsExamined: 6000,
    totalKeysExamined: 1,
    // MongoDB says this only after it ran the pipeline.
    ...scans,
  };
  expect(
    await explained({
      queryPlanner: {
        shards: {
          a: { stages: [{ $cursor: plannerOf(found) }, { $lookup: {} }] },
          b: plannerOf(scan),
        },
      },
      executionStats: {
        shards: {
          a: {
            stages: [{ $cursor: statsOf(3, 4, plannerOf(found)) }, looked],
          },
          b: statsOf(20, 0, plannerOf(scan)),
        },
      },
    }),
  ).toEqual({
    plan: [found, { stage: "$lookup", ...scans }, scan],
    docsExamined: 6023,
    keysExamined: 5,
    returned: 4,
    milliseconds: 20,
  });
});

test("explain-mongodb-query has also what is inside of `$unionWith` and `$facet`", async () => {
  const partOf = (
    plan: Schema.Json,
    documents: number,
    keys: number,
  ): Schema.Json => statsOf(documents, keys, plannerOf(plan));
  const unionWith = (pipeline: Schema.Json): Schema.Json => ({
    $unionWith: { coll: "b", pipeline },
  });
  const read = async (reply: Schema.Json) =>
    await explained({ queryPlanner: reply, executionStats: reply });
  const looked = {
    // Its numbers have all that its pipeline reads.
    $lookup: { from: "c", pipeline: [unionWith([])] },
    totalDocsExamined: 28,
    totalKeysExamined: 0,
    ...scans,
  };
  const union = unionWith([
    { $cursor: partOf(found, 20, 2) },
    unionWith([{ $cursor: partOf(scan, 7, 0) }]),
  ]);
  expect(
    await read({
      stages: [
        { $cursor: partOf(scan, 4, 0) },
        { $facet: { x: [looked], y: [union] } },
      ],
      // The words of the caller are no numbers.
      command: { pipeline: [{ $match: { totalDocsExamined: 5 } }] },
    }),
  ).toEqual({
    plan: [
      scan,
      "$facet",
      { stage: "$lookup", ...scans },
      "$unionWith",
      found,
      "$unionWith",
      scan,
    ],
    docsExamined: 59,
    keysExamined: 2,
    returned: 6,
    // MongoDB measures the inner ones from the start of the whole, and runs them two times.
    milliseconds: 4,
  });
  const inside = { splitPipeline: null, shards: { a: partOf(found, 200, 2) } };
  expect(
    await read({
      splitPipeline: { mergerPart: [{ $mergeCursors: {} }, unionWith(inside)] },
      shards: { a: partOf(scan, 146, 0), b: partOf(scan, 154, 0) },
    }),
  ).toEqual({
    plan: [scan, scan, "$mergeCursors", "$unionWith", found],
    docsExamined: 500,
    keysExamined: 2,
    returned: 6,
    milliseconds: 154,
  });
});

test("explain-mongodb-query gives no number that MongoDB did not give", async () => {
  const stage = { $collStats: { count: {} } };
  const ended = { ...stage, nReturned: 1, executionTimeMillisEstimate: 0 };
  expect(
    await explained({
      queryPlanner: { stages: [stage] },
      executionStats: { stages: [ended] },
    }),
  ).toEqual({
    plan: ["$collStats"],
    docsExamined: null,
    keysExamined: null,
    returned: null,
    milliseconds: null,
  });
});

test("explain-mongodb-query gives the plan also if the time is up, and hides no other error", async () => {
  const queryPlanner = plannerOf(scan);
  expect(
    await explained({ queryPlanner, executionStats: "MaxTimeMSExpired" }),
  ).toEqual({
    plan: [scan],
    docsExamined: null,
    keysExamined: null,
    returned: null,
    milliseconds: null,
  });
  expect(
    await explained({ queryPlanner, executionStats: "Unauthorized" }),
  ).toMatchObject(failure(expect.stringContaining("The server said no")));
});

test("SUCO_MONGODB can have more than one database, each with its name", async () => {
  const other =
    "mongodb://reader:p%40ss@a.example:27017,b.example/logs?replicaSet=rs0&tlsCAFile=/etc/ca.pem";
  const both = `shop=${ADDRESS} logs=${other}`;
  const read = async (address: string, input: Input = {}) => {
    const { run, log } = inWorld(SHOP, address);
    const output = await run("read-mongodb-schema", input);
    return { output, address: log()[1]?.["address"] };
  };
  expect(await read(both, { database: "logs" })).toMatchObject({
    address: other,
  });
  const names = "Give the name of one database. SUCO_MONGODB has";
  for (const [address, input, reason] of [
    [both, {}, `${names} shop, logs`],
    [both, { database: "log" }, `${names} shop, logs`],
    [ADDRESS, { database: "shop" }, `${names} one without a name`],
    // Without a name, MongoDB would take the database `test`, which is empty.
    ["mongodb://a.example/", {}, "must be mongodb://"],
    ["mongodb://a.example?tls=true", {}, "must be mongodb://"],
    ["mongodb://reader:12/ab@a.example", {}, "must be mongodb://"],
    ["postgres://a.example/shop", {}, "must be mongodb://"],
    // The first server would get the password of the second one.
    [`${ADDRESS},${other}`, {}, "must be mongodb://"],
    [`${other}&a=${ADDRESS}`, {}, "must be mongodb://"],
  ] as const) {
    const { output, address: used } = await read(address, input);
    expect(output).toMatchObject(failure(expect.stringContaining(reason)));
    expect(used).toBeUndefined();
  }
});

test("an error has the words of MongoDB, and nothing of the address", async () => {
  const address = 'mongodb://reader:p%22@127.0.0.1/shop?a=b"c';
  const errorOf = async (world: World) => {
    const { run } = inWorld(world, address);
    return await run("read-mongodb-schema", {});
  };
  for (const name of ["MongoServerError", "MongoNetworkError"]) {
    const refusal = { name, message: "Not today" };
    expect(await errorOf({ refusal })).toMatchObject(failure("Not today"));
  }
  // What reads the address can repeat each part of it, in each form.
  const own = "mongosh cannot use the address in SUCO_MONGODB:";
  const message = `No ${JSON.stringify(address)}, p" or b"c`;
  for (const [more, reason] of [
    [{ name: "MongoParseError" }, `${own} MongoParseError`],
    [{ name: "Error", code: "ENOENT" }, `${own} ENOENT`],
  ] as const) {
    const refusal = { ...more, message };
    expect(await errorOf({ refusal })).toMatchObject(failure(reason));
  }
  expect(await errorOf({ crash: message })).toMatchObject(
    failure(expect.stringMatching(/^mongosh ended with 3\. [^"]*$/u)),
  );
});

test("an error says if `mongosh` is not there, or says nothing", async () => {
  const { run } = inWorld({ isSilent: true });
  expect(
    await run("read-mongodb-schema", { timeoutSeconds: 1 }, here, 10),
  ).toMatchObject(failure("No answer in 1 seconds"));

  const empty = join(home, "empty");
  mkdirSync(empty);
  const env = { PATH: empty, SUCO_MONGODB: ADDRESS };
  const around = { folder: home, env };
  const { output } = await runAbility("read-mongodb-schema", {}, around);
  expect(output).toMatchObject(failure(expect.stringContaining("Install")));
});
