import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as BunServices from "@effect/platform-bun/BunServices";
import { DateTime, Effect, Fiber, FileSystem, Layer, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";
import { RunLog } from "suco/runs";
import { makeConnect } from "../abilities/aws/_aws/index.ts";
import { CompareAwsCosts } from "../abilities/aws/compare-aws-costs/contract.ts";
import { CompareAwsCostsImplementation } from "../abilities/aws/compare-aws-costs/run.ts";
import { addFor } from "./fixtures/add.ts";
import { runAbility } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const ACCOUNT = "123456789012";
const INVENTORY = "read-aws-inventory";
const LOGS = "read-aws-log-errors";
const COSTS = "compare-aws-costs";
const GROUP = { region: "eu-west-1", logGroup: "/aws/lambda/orders" };
const DENIED =
  "aws: [ERROR]: An error occurred (AccessDenied) when calling the DescribeDBInstances operation: User: arn:aws:iam::123456789012:user/u is not authorized to perform: rds:DescribeDBInstances";

/**
 * An AWS CLI that gives what `answers` has for a command, or for a region and a command. Each answer has
 * the form that the real one gives for the `--query` of Suco. Costs come for each day that was asked for.
 */
const AWS = `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
const dir = process.env.FAKES;
const args = process.argv.slice(2);
const command = args.slice(0, 2).join(" ");
const flag = (name) => args.find((arg) => arg.startsWith(name + "="))?.slice(name.length + 1);
const region = flag("--region");
// With an "=", the real one does not see it.
const input = JSON.parse(args[args.indexOf("--cli-input-json") + 1]);
appendFileSync(dir + "/calls", JSON.stringify({ command, region, input, args, attempts: process.env.AWS_MAX_ATTEMPTS, retryMode: process.env.AWS_RETRY_MODE, pid: process.pid }) + "\\n");
const give = (value) => { console.log(JSON.stringify(value)); process.exit(0); };
const fail = (text) => { console.error("\\n" + text); process.exit(254); };
if (flag("--output") !== "json" || !args.includes("--no-cli-auto-prompt")) fail("Wrong flags");
const answers = JSON.parse(readFileSync(dir + "/answers", "utf8"));
const answer = answers[region + " " + command] ?? answers[command];
if (answer === "waits") await Bun.sleep(60_000);
if (typeof answer === "string") fail(answer);
if (Array.isArray(answer?.pages)) give(answer.pages[Number(input.NextPageToken ?? 0)]);
if (answer !== undefined) give(answer);
if (command === "sts get-caller-identity") give("${ACCOUNT}");
if (command !== "ce get-cost-and-usage") give({ found: 0, first: [] });
const { Start, End } = input.TimePeriod;
const days = [];
for (let at = Date.parse(Start); at < Date.parse(End); at += 86_400_000) {
  const day = new Date(at).toISOString().slice(0, 10);
  const isNew = day.slice(0, 7) !== Start.slice(0, 7);
  const cost = (service, amount) => ({ service, amount, unit: "USD" });
  days.push({ day, costs: [cost("Same", "1.001"), ...(isNew ? [cost("New", "2.5")] : [cost("Gone", "0.5")])] });
}
const from = Number(input.NextPageToken ?? 0);
give({ days: days.slice(from, from + 30), next: from + 30 < days.length ? String(from + 30) : null });
`;

let home = "";
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-aws-"));
  addFor(home, "aws");
  writeFileSync(join(home, "aws"), AWS, { mode: 0o700 });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const answer = (answers: Record<string, unknown>) =>
  writeFileSync(join(home, "answers"), JSON.stringify(answers));
beforeEach(() => {
  answer({});
  writeFileSync(join(home, "calls"), "");
});

const json = Schema.decodeSync(Schema.fromJsonString(Schema.Json));
const run = async (
  ability: string,
  input: object,
  path = `${home}:/usr/bin`,
) => {
  const { exitCode, output } = await runAbility(ability, input, {
    folder: home,
    env: { PATH: path, FAKES: home, AWS_RETRY_MODE: "legacy" },
  });
  if (exitCode === 0) {
    return Schema.decodeUnknownSync(Schema.Json)(output);
  }
  const { error } = Schema.decodeUnknownSync(
    Schema.Struct({ error: Schema.optionalKey(Schema.Json) }),
  )(output);
  return { failed: error ?? null };
};
const calls = () =>
  readFileSync(join(home, "calls"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => json(line));

test("the inventory looks in all regions that are on, and says where nobody may look", async () => {
  const web = { id: "i-1", name: "web", type: "t3.micro", state: "running" };
  answer({
    "ec2 describe-regions": ["eu-west-1", "us-east-1"],
    "eu-west-1 ec2 describe-instances": { found: 1, first: [web] },
    "us-east-1 lambda list-functions": {
      found: 21,
      first: Array.from({ length: 20 }, (_, i) => ({
        id: `f${i}`,
        type: null,
      })),
    },
    "eu-west-1 rds describe-db-instances": DENIED,
    // Another form is also not "there is nothing".
    "us-east-1 ecs list-clusters": {},
  });
  expect(await run(INVENTORY, {})).toMatchObject({
    account: ACCOUNT,
    regions: ["eu-west-1", "us-east-1"],
    resources: [
      { region: "eu-west-1", service: "ec2", first: [web], more: false },
      { region: "us-east-1", service: "lambda", found: 21, more: true },
    ],
    unreadable: [
      { region: "eu-west-1", service: "rds", reason: DENIED },
      {
        region: "us-east-1",
        service: "ecs",
        reason: expect.stringContaining("cannot read the answer"),
      },
    ],
  });
  for (const region of ["eu-west-1", "us-east-1"]) {
    expect(calls()).toContainEqual(
      expect.objectContaining({
        command: "s3api list-buckets",
        region,
        input: { BucketRegion: region },
      }),
    );
  }
});

test("the inventory asks only in the regions that the caller names, also to sign in", async () => {
  await run(INVENTORY, { regions: ["eusc-de-east-1"], limit: 3 });
  const all = calls();
  expect(all).toHaveLength(8);
  expect(all).not.toContainEqual(
    expect.not.objectContaining({ region: "eusc-de-east-1" }),
  );
  expect(all).toContainEqual(
    expect.objectContaining({
      args: expect.arrayContaining([expect.stringContaining("first: @[:3]")]),
    }),
  );
});

test("exactly 20 resources fit at limit 20", async () => {
  const first = Array.from({ length: 20 }, (_, i) => ({ id: `f${i}` }));
  answer({ "lambda list-functions": { found: 20, first } });
  expect(
    await run(INVENTORY, { regions: ["eu-west-1"], limit: 20 }),
  ).toMatchObject({
    resources: [{ service: "lambda", found: 20, first, more: false }],
  });
});

test("logs give the newest errors first, and say if there are more", async () => {
  const time = Date.parse("2026-12-26T20:00:00Z");
  const events = Array.from({ length: 26 }, (_, i) => ({
    time: time - i,
    stream: "worker",
    message: i === 0 ? "E".repeat(1001) : `ERROR ${i}`,
  }));
  answer({ "logs filter-log-events": events });
  const found = await run(LOGS, { ...GROUP, to: "2026-12-26T21:00:00+01:00" });
  expect(found).toMatchObject({
    account: ACCOUNT,
    region: "eu-west-1",
    from: "2026-12-26T19:00:00.000Z",
    to: "2026-12-26T20:00:00.000Z",
    more: true,
  });
  expect(found).toHaveProperty("events.length", 25);
  expect(found).toHaveProperty("events.0", {
    time: "2026-12-26T20:00:00.000Z",
    stream: "worker",
    message: "E".repeat(1000),
    truncated: true,
  });
  expect(calls()[1]).toMatchObject({
    args: expect.arrayContaining(["--max-items=26", "--no-cli-pager"]),
    input: {
      logGroupName: GROUP.logGroup,
      filterPattern: expect.stringContaining("?ERROR ?Error ?error"),
      startTime: time - 3_600_000,
      endTime: time,
      startFromHead: false,
    },
  });
  answer({ "logs filter-log-events": events.slice(1) });
  expect(await run(LOGS, GROUP)).toMatchObject({ more: false });
});

test("logs hide a secret before they are cut, and keep the reason", async () => {
  const time = Date.parse("2026-12-26T20:00:00Z");
  const stream = "worker";
  const reason = "ERROR 10.0.0.5: password authentication failed for ada";
  const messages = [
    `${"x".repeat(970)} PASSWORD=${"n0body".repeat(9)}`,
    reason,
  ];
  answer({
    "logs filter-log-events": messages.map((message) => ({
      time,
      stream,
      message,
    })),
  });
  expect(await run(LOGS, GROUP)).toMatchObject({
    events: [
      { message: `${"x".repeat(970)} PASSWORD=<hidden>`, truncated: false },
      { message: reason },
    ],
  });
});

test("the logs contract explains the older results and inclusive continuation", () => {
  const { exitCode, stdout } = Bun.spawnSync(
    [process.execPath, MAIN, "show", LOGS],
    {
      cwd: home,
      env: { PATH: home, HOME: home, SUCO_DATA: "memory" },
    },
  );
  expect(exitCode).toBe(0);
  const shown = String(stdout);
  expect(shown).toContain(
    "older events between `from` and the last event returned",
  );
  expect(shown).toContain("some events come again, and none is lost");
});

test("a text of the input cannot be a flag, a file or an address", async () => {
  answer({ "logs filter-log-events": [] });
  const logGroup = "file:///etc/hostname";
  const pattern = "--endpoint-url=http://example.com";
  const profile = "--debug";
  await run(LOGS, { ...GROUP, logGroup, pattern, profile });
  const [signIn, ask] = calls();
  const args = expect.arrayContaining(["--profile=--debug"]);
  expect(signIn).toMatchObject({ args });
  expect(ask).toMatchObject({
    args,
    input: { logGroupName: logGroup, filterPattern: pattern },
  });
  expect(ask).toMatchObject({
    args: expect.not.arrayContaining([logGroup, pattern, profile]),
  });
  expect(await run(LOGS, { ...GROUP, region: "x.example.com/" })).toEqual({
    failed: null,
  });
});

test("profiles with NUL or line breaks are rejected before starting aws", async () => {
  for (const profile of ["ab\0cd", "ab\ncd", "ab\r", "ab\u2028cd"]) {
    expect(await run(LOGS, { ...GROUP, profile })).toEqual({ failed: null });
  }
  expect(calls()).toHaveLength(0);
});

test("an error has the words of aws, and says in which account it was", async () => {
  const expired =
    "aws: [ERROR]: Error when retrieving token from sso: Token has expired and refresh failed";
  answer({ "sts get-caller-identity": expired });
  expect(await run(COSTS, { profile: "staging" })).toEqual({
    failed: { _tag: "AwsFailed", reason: expired, region: "us-east-1" },
  });
  expect(calls()).toHaveLength(1);
  const missing =
    "aws: [ERROR]: An error occurred (ResourceNotFoundException) when calling the FilterLogEvents operation: The specified log group does not exist.";
  answer({ "logs filter-log-events": missing });
  expect(await run(LOGS, GROUP)).toEqual({
    failed: {
      _tag: "AwsFailed",
      reason: missing,
      account: ACCOUNT,
      region: "eu-west-1",
    },
  });
  expect(await run(LOGS, GROUP, "/nowhere")).toMatchObject({
    failed: { reason: expect.stringContaining("Install the AWS CLI") },
  });
});

test("a CLI that cannot start reports the OS error when it is not NotFound", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const osError = yield* fs.readFile(home).pipe(Effect.flip);
    expect(osError.message).not.toStartWith("NotFound");
    const error = yield* makeConnect.pipe(
      Effect.flatMap((connect) => connect(undefined, "eu-west-1")),
      Effect.provide(
        Layer.mock(ChildProcessSpawner.ChildProcessSpawner, {
          spawn: () => Effect.fail(osError),
        }),
      ),
      Effect.flip,
    );
    expect(error).toMatchObject({
      reason: osError.message,
      region: "eu-west-1",
    });
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise));

/** Compare the costs in this process, with a clock of the test. */
const compareAt = (now: string, waits: "120 seconds" | "0 seconds") => {
  const before = process.env["PATH"];
  process.env["PATH"] = `${home}:${before ?? ""}`;
  process.env["FAKES"] = home;
  return Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe(now).epochMilliseconds);
    const compare = yield* CompareAwsCosts;
    const fiber = yield* compare({}).pipe(Effect.forkChild);
    yield* Effect.promise(() => Bun.sleep(20)).pipe(
      Effect.repeat({ until: () => calls().length > 0 }),
    );
    yield* TestClock.adjust(waits);
    return yield* Fiber.join(fiber);
  }).pipe(
    Effect.provide(
      CompareAwsCostsImplementation.layer.pipe(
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
  );
};

test.each([
  {
    now: "2026-05-15T10:00:00Z",
    thisMonth: { from: "2026-05-01", to: "2026-05-13", total: 45.51 },
    lastMonth: { from: "2026-04-01", to: "2026-04-13", total: 19.51 },
    services: [
      { service: "New", thisMonth: 32.5, lastMonth: 0 },
      { service: "Gone", thisMonth: 0, lastMonth: 6.5 },
      { service: "Same", thisMonth: 13.01, lastMonth: 13.01 },
    ],
  },
  {
    // The month before is shorter.
    now: "2026-03-31T10:00:00Z",
    thisMonth: { from: "2026-03-01", to: "2026-03-28", total: 98.03 },
    lastMonth: { from: "2026-02-01", to: "2026-02-28", total: 42.03 },
  },
  {
    // This month has no complete day yet.
    now: "2026-01-02T10:00:00Z",
    thisMonth: { from: "2025-12-01", to: "2025-12-30" },
    lastMonth: { from: "2025-11-01", to: "2025-11-30" },
  },
])("on $now, the costs are of the same days of two months", (one) =>
  Effect.gen(function* () {
    const { now, ...expected } = one;
    expect(yield* compareAt(now, "0 seconds")).toMatchObject({
      account: ACCOUNT,
      region: "all",
      found: 3,
      more: false,
      ...expected,
    });
    expect(calls()[1]).toMatchObject({
      command: "ce get-cost-and-usage",
      region: "us-east-1",
      input: {
        Granularity: "DAILY",
        Filter: { Dimensions: { Key: "LINKED_ACCOUNT", Values: [ACCOUNT] } },
      },
    });
  }).pipe(Effect.runPromise),
);

test.each([
  ["2026-03-02", "2026-02-28", "2026-01-28", "2026-03-01"],
  ["2028-03-02", "2028-02-29", "2028-01-29", "2028-03-01"],
  ["2028-04-02", "2028-03-29", "2028-02-29", "2028-03-30"],
  ["2026-04-01", "2026-03-28", "2026-02-28", "2026-03-29"],
  ["2026-04-02", "2026-03-28", "2026-02-28", "2026-03-29"],
  ["2026-06-02", "2026-05-30", "2026-04-30", "2026-05-31"],
  ["2026-08-01", "2026-07-30", "2026-06-30", "2026-07-31"],
  ["2026-08-02", "2026-07-30", "2026-06-30", "2026-07-31"],
  ["2026-12-31", "2026-12-29", "2026-11-29", "2026-12-30"],
  ["2027-01-02", "2026-12-30", "2026-11-30", "2026-12-31"],
])("cost window and query end on %s", (now, current, previous, end) =>
  Effect.gen(function* () {
    const from = `${previous.slice(0, 7)}-01`;
    expect(yield* compareAt(now, "0 seconds")).toMatchObject({
      thisMonth: { from: `${current.slice(0, 7)}-01`, to: current },
      lastMonth: { from, to: previous },
    });
    expect(calls()[1]).toMatchObject({
      input: { TimePeriod: { Start: from, End: end } },
    });
  }).pipe(Effect.runPromise),
);

test("small refunds round to zero, but larger refunds stay negative", () => {
  answer({
    "ce get-cost-and-usage": {
      next: null,
      days: [
        {
          day: "2026-05-01",
          costs: [{ service: "Small refund", amount: "-0.001", unit: "USD" }],
        },
        {
          day: "2026-04-01",
          costs: [{ service: "Refund", amount: "-1.25", unit: "USD" }],
        },
      ],
    },
  });
  return Effect.gen(function* () {
    const result = yield* compareAt("2026-05-15", "0 seconds");
    expect(result.thisMonth.total).toBe(0);
    expect(result.lastMonth.total).toBe(-1.25);
    expect(result.services).toContainEqual({
      service: "Small refund",
      thisMonth: 0,
      lastMonth: 0,
    });
  }).pipe(Effect.runPromise);
});

test("a throttled Cost Explorer request is sent once in standard retry mode", async () => {
  answer({
    "ce get-cost-and-usage":
      "An error occurred (ThrottlingException) when calling the GetCostAndUsage operation",
  });
  expect(await run(COSTS, {})).toMatchObject({
    failed: { reason: expect.stringContaining("ThrottlingException") },
  });
  expect(calls()).toMatchObject([
    {
      command: "sts get-caller-identity",
      attempts: "2",
      retryMode: "standard",
    },
    { command: "ce get-cost-and-usage", attempts: "1", retryMode: "standard" },
  ]);
});

test("Cost Explorer gets no request a second time, and at most five", async () => {
  const pages = Array.from({ length: 6 }, (_, i) => ({
    days: [],
    next: String(i + 1),
  }));
  answer({ "ce get-cost-and-usage": { pages } });
  expect(await run(COSTS, {})).toMatchObject({
    failed: { reason: expect.stringContaining("more than 5 pages") },
  });
  const [, ...asked] = calls();
  expect(asked).toHaveLength(5);
  expect(asked).not.toContainEqual(
    expect.not.objectContaining({ attempts: "1" }),
  );
});

test("an aws that says nothing is stopped after 120 seconds", () => {
  answer({ "sts get-caller-identity": "waits" });
  return compareAt("2026-05-15T10:00:00Z", "120 seconds").pipe(
    Effect.flip,
    Effect.map((error) => {
      expect(error).toMatchObject({
        _tag: "AwsFailed",
        reason: expect.stringContaining("120 seconds"),
      });
      const [{ pid }] = Schema.decodeUnknownSync(
        Schema.NonEmptyArray(Schema.Struct({ pid: Schema.Int })),
      )(calls());
      expect(() => process.kill(pid, 0)).toThrow();
    }),
    Effect.runPromise,
  );
});
