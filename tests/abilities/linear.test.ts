import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { ConfigProvider, Effect, Fiber, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { CreateLinearIssue } from "../../src/abilities/create-linear-issue/contract.ts";
import { CreateLinearIssueLive } from "../../src/abilities/create-linear-issue/live.ts";
import { EnsureLinearIssue } from "../../src/abilities/ensure-linear-issue/contract.ts";
import { EnsureLinearIssueLive } from "../../src/abilities/ensure-linear-issue/live.ts";
import { FindLinearIssues } from "../../src/abilities/find-linear-issues/contract.ts";
import { FindLinearIssuesLive } from "../../src/abilities/find-linear-issues/live.ts";
import { AppConfig } from "../../src/config/index.ts";
import { Linear, LinearTeamNotFound } from "../../src/linear/index.ts";
import { RunLog } from "../../src/runs/index.ts";
import {
  API_KEY,
  linearWorkspace,
  refusal,
  serve,
} from "../fixtures/linear.ts";

const Json = Schema.fromJsonString(Schema.Unknown);

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The Linear abilities, connected to the API at `url`. */
const abilitiesAt = (url: string, key: { LINEAR_API_KEY?: string } = {}) =>
  EnsureLinearIssueLive.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(FindLinearIssuesLive.layer, CreateLinearIssueLive.layer),
    ),
    Layer.provide([Linear.layer, RunLog.layerNoop]),
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
    Layer.provide([AppConfig.layer, FetchHttpClient.layer]),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({ env: { LINEAR_API_URL: url, ...key } }),
      ),
    ),
  );

const connected = (url: string) =>
  abilitiesAt(url, { LINEAR_API_KEY: API_KEY });

test("a new issue is found by its title, but only in its own team", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, issues } = yield* linearWorkspace;
      yield* Effect.gen(function* () {
        const createIssue = yield* CreateLinearIssue;
        const findIssues = yield* FindLinearIssues;

        const issue = yield* createIssue({
          team: "eng",
          title: "Disk is full",
          description: "On **db-1**",
        });
        expect(issue).toMatchObject({
          identifier: "ENG-1",
          title: "Disk is full",
          state: { type: "unstarted" },
        });
        expect(issues.all()).toMatchObject([{ description: "On **db-1**" }]);
        yield* createIssue({ team: "ENG", title: "Disk is full again" });

        const find = (team: string, title: string) =>
          findIssues({ team, title });
        expect(yield* find("ENG", "DISK IS FULL")).toEqual({
          issues: [issue],
          next: null,
        });
        expect((yield* find("OPS", "Disk is full")).issues).toEqual([]);
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

test("an issue on the second page is found", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, move } = yield* linearWorkspace;
      yield* Effect.gen(function* () {
        const createIssue = yield* CreateLinearIssue;
        const findIssues = yield* FindLinearIssues;
        const ensureIssue = yield* EnsureLinearIssue;
        const input = { team: "OPS", title: "Disk is full" };

        const closed = yield* createIssue(input).pipe(
          Effect.replicateEffect(50),
        );
        expect((yield* findIssues(input)).next).toBeNull();
        for (const { identifier } of closed) {
          move(identifier, "completed");
        }
        // The emulator lists the oldest first, so this one is on the next page.
        const open = yield* createIssue(input);

        const { issues, next } = yield* findIssues(input);
        expect(issues).toHaveLength(50);
        expect(yield* findIssues({ ...input, after: String(next) })).toEqual({
          issues: [open],
          next: null,
        });
        expect(yield* findIssues({ ...input, openOnly: true })).toEqual({
          issues: [open],
          next: null,
        });
        expect(yield* ensureIssue(input)).toEqual({
          issue: open,
          created: false,
        });
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

test("ensure-linear-issue creates an issue only if none is open", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, move } = yield* linearWorkspace;
      yield* Effect.gen(function* () {
        const ensureIssue = yield* EnsureLinearIssue;
        const report = ensureIssue({ team: "ENG", title: "Disk is full" }).pipe(
          Effect.map(({ issue, created }) => [issue.identifier, created]),
        );

        expect(yield* report).toEqual(["ENG-1", true]);
        expect(yield* report).toEqual(["ENG-1", false]);
        move("ENG-1", "started");
        expect(yield* report).toEqual(["ENG-1", false]);
        move("ENG-1", "completed");
        expect(yield* report).toEqual(["ENG-2", true]);
        move("ENG-2", "canceled");
        expect(yield* report).toEqual(["ENG-3", true]);
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

test("each Linear ability says that a team does not exist", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, issues } = yield* linearWorkspace;
      yield* Effect.gen(function* () {
        const input = { team: "NOPE", title: "Disk is full" };
        const errors = yield* Effect.all([
          Effect.flip((yield* FindLinearIssues)(input)),
          Effect.flip((yield* CreateLinearIssue)(input)),
          Effect.flip((yield* EnsureLinearIssue)(input)),
        ]);
        const notFound = LinearTeamNotFound.make({ team: "NOPE" });
        expect(errors).toEqual([notFound, notFound, notFound]);
        expect(issues.all()).toEqual([]);
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

const failure = Effect.gen(function* () {
  const findIssues = yield* FindLinearIssues;
  const error = yield* Effect.flip(findIssues({ team: "ENG" }));
  return "reason" in error ? [error._tag, error.reason] : [error._tag];
});

test("a missing or wrong API key is an access problem", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url } = yield* linearWorkspace;
      expect(yield* failure.pipe(Effect.provide(abilitiesAt(url)))).toEqual([
        "LinearAccessDenied",
        expect.stringContaining("LINEAR_API_KEY"),
      ]);
      const wrong = abilitiesAt(url, { LINEAR_API_KEY: "wrong" });
      expect(yield* failure.pipe(Effect.provide(wrong))).toEqual([
        "LinearAccessDenied",
        "Authentication required",
      ]);
    }).pipe(Effect.scoped),
  ));

test.each([
  [
    "its rate limit",
    () => refusal(429, "RATELIMITED", "Rate limit exceeded"),
    "Rate limit exceeded",
  ],
  [
    "a page of a proxy",
    () => new Response("<h1>Bad gateway</h1>", { status: 502 }),
    "The answer is not GraphQL (HTTP 502)",
  ],
  [
    "no data",
    () => Response.json({ data: null }),
    expect.stringContaining("Expected"),
  ],
])("an answer with %s is a failed request", (_, answer, reason) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const url = yield* serve(answer);
      expect(yield* failure.pipe(Effect.provide(connected(url)))).toEqual([
        "LinearRequestFailed",
        reason,
      ]);
    }).pipe(Effect.scoped),
  ),
);

test("no answer in ten seconds is a failed request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const asked = Promise.withResolvers<void>();
      const url = yield* serve(() => {
        asked.resolve();
        return new Promise(() => {});
      });
      const waiting = yield* failure.pipe(
        Effect.provide(connected(url)),
        Effect.forkChild,
      );
      yield* Effect.promise(() => asked.promise);
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(waiting)).toEqual([
        "LinearRequestFailed",
        "Linear did not answer in 10 seconds",
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

/** Run `ensure-linear-issue` in a process of its own, as an agent does. */
const reportWith = async (env: Readonly<Record<string, string>>) => {
  const input = '{"team":"ENG","title":"Disk is full"}';
  const suco = Bun.spawn(
    ["bun", "src/main.ts", "run", "ensure-linear-issue", "--input", input],
    {
      cwd: ROOT,
      env: { PATH: process.env["PATH"], SUCO_DATA: "memory", ...env },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(suco.stdout).text(),
    new Response(suco.stderr).text(),
    suco.exited,
  ]);
  return { stdout, stderr, exitCode };
};

test("the suco command reports a problem to Linear once", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, issues } = yield* linearWorkspace;
      const report = (key: string) =>
        Effect.promise(() =>
          reportWith({ LINEAR_API_URL: url, LINEAR_API_KEY: key }),
        );

      for (const created of [true, false]) {
        const { stdout } = yield* report(API_KEY);
        expect(yield* Schema.decodeEffect(Json)(stdout)).toMatchObject({
          issue: { identifier: "ENG-1" },
          created,
        });
      }
      expect(issues.all()).toHaveLength(1);

      const refused = yield* report("lin_api_secret");
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr).toContain("LinearAccessDenied");
      expect(refused.stdout + refused.stderr).not.toContain("lin_api_secret");
    }).pipe(Effect.scoped),
  ));
