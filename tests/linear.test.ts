import { expect, test } from "bun:test";
import { ConfigProvider, Effect, Fiber, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { RunLog } from "suco/runs";
import { LinearTeamNotFound } from "../abilities/linear/_linear/index.ts";
import { CreateLinearIssue } from "../abilities/linear/create-linear-issue/contract.ts";
import { CreateLinearIssueImplementation } from "../abilities/linear/create-linear-issue/run.ts";
import { EnsureLinearIssue } from "../abilities/linear/ensure-linear-issue/contract.ts";
import { EnsureLinearIssueImplementation } from "../abilities/linear/ensure-linear-issue/run.ts";
import { FindLinearIssues } from "../abilities/linear/find-linear-issues/contract.ts";
import { FindLinearIssuesImplementation } from "../abilities/linear/find-linear-issues/run.ts";
import { API_KEY, linearWorkspace, refusal, serve } from "./fixtures/linear.ts";

const abilitiesAt = (url: string, key: { LINEAR_API_KEY?: string } = {}) =>
  EnsureLinearIssueImplementation.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        FindLinearIssuesImplementation.layer,
        CreateLinearIssueImplementation.layer,
      ),
    ),
    Layer.provide(RunLog.layerNoop),
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({ env: { LINEAR_API_URL: url, ...key } }),
      ),
    ),
  );
const connected = (url: string) =>
  abilitiesAt(url, { LINEAR_API_KEY: API_KEY });
const failure = FindLinearIssues.pipe(
  Effect.flatMap((find) => Effect.flip(find({ team: "ENG" }))),
  Effect.map((err) => ("reason" in err ? [err._tag, err.reason] : [err._tag])),
);

test("create, find, paginate, deduplicate, and reject missing teams against Linear schema", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, issues, move } = yield* linearWorkspace;
      yield* Effect.gen(function* () {
        const createIssue = yield* CreateLinearIssue;
        const findIssues = yield* FindLinearIssues;
        const ensureIssue = yield* EnsureLinearIssue;

        const first = yield* createIssue({
          team: "eng",
          title: "Disk is full",
          description: "On **db-1**",
        });
        expect(first).toMatchObject({
          identifier: "ENG-1",
          title: "Disk is full",
          state: { type: "unstarted" },
        });
        expect(issues.all()).toMatchObject([{ description: "On **db-1**" }]);
        yield* createIssue({ team: "ENG", title: "Disk is full again" });
        expect(
          yield* findIssues({ team: "ENG", title: "DISK IS FULL" }),
        ).toEqual({
          issues: [first],
          next: null,
        });
        expect(
          (yield* findIssues({ team: "OPS", title: "Disk is full" })).issues,
        ).toEqual([]);

        const report = ensureIssue({ team: "ENG", title: "Disk is full" }).pipe(
          Effect.map(({ issue, created }) => [issue.identifier, created]),
        );
        expect(yield* report).toEqual(["ENG-1", false]);
        move("ENG-1", "started");
        expect(yield* report).toEqual(["ENG-1", false]);
        move("ENG-1", "completed");
        expect(yield* report).toEqual(["ENG-3", true]);
        move("ENG-3", "canceled");
        expect(yield* report).toEqual(["ENG-4", true]);

        const ops = { team: "OPS", title: "Disk is full" };
        const closed = yield* createIssue(ops).pipe(Effect.replicateEffect(50));
        expect((yield* findIssues(ops)).next).toBeNull();
        for (const { identifier } of closed) {
          move(identifier, "completed");
        }
        const open = yield* createIssue(ops);
        const page = yield* findIssues(ops);
        expect(page.issues).toHaveLength(50);
        expect(yield* findIssues({ ...ops, after: String(page.next) })).toEqual(
          {
            issues: [open],
            next: null,
          },
        );
        expect(yield* findIssues({ ...ops, openOnly: true })).toEqual({
          issues: [open],
          next: null,
        });
        expect(yield* ensureIssue(ops)).toEqual({
          issue: open,
          created: false,
        });

        const nope = { team: "NOPE", title: "Disk is full" };
        const notFound = LinearTeamNotFound.make({ team: "NOPE" });
        expect(
          yield* Effect.all([
            Effect.flip(findIssues(nope)),
            Effect.flip(createIssue(nope)),
            Effect.flip(ensureIssue(nope)),
          ]),
        ).toEqual([notFound, notFound, notFound]);
      }).pipe(Effect.provide(connected(url)));

      expect(yield* failure.pipe(Effect.provide(abilitiesAt(url)))).toEqual([
        "SecretMissing",
        expect.stringContaining("LINEAR_API_KEY"),
      ]);
      expect(
        yield* failure.pipe(
          Effect.provide(abilitiesAt(url, { LINEAR_API_KEY: "wrong" })),
        ),
      ).toEqual(["LinearAccessDenied", "Authentication required"]);
    }).pipe(Effect.scoped),
  ));

test.each([
  [
    "rate limit",
    () => refusal(429, "RATELIMITED", "Rate limit exceeded"),
    "Rate limit exceeded",
  ],
  [
    "non-GraphQL proxy",
    () => new Response("<h1>Bad gateway</h1>", { status: 502 }),
    "The answer is not GraphQL (HTTP 502)",
  ],
  [
    "null data",
    () => Response.json({ data: null }),
    expect.stringContaining("Expected"),
  ],
])("HTTP failure: %s", (_, answer, reason) =>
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
