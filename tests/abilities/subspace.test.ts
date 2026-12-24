import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as BunServices from "@effect/platform-bun/BunServices";
import { ConfigProvider, Effect, Fiber, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { CommentOnSubspaceIssue } from "../../src/abilities/comment-on-subspace-issue/contract.ts";
import { CommentOnSubspaceIssueLive } from "../../src/abilities/comment-on-subspace-issue/live.ts";
import { CreateSubspaceIssue } from "../../src/abilities/create-subspace-issue/contract.ts";
import { CreateSubspaceIssueLive } from "../../src/abilities/create-subspace-issue/live.ts";
import { EnsureSubspaceIssue } from "../../src/abilities/ensure-subspace-issue/contract.ts";
import { EnsureSubspaceIssueLive } from "../../src/abilities/ensure-subspace-issue/live.ts";
import { FindSubspaceIssues } from "../../src/abilities/find-subspace-issues/contract.ts";
import { FindSubspaceIssuesLive } from "../../src/abilities/find-subspace-issues/live.ts";
import { ReadSubspaceIssue } from "../../src/abilities/read-subspace-issue/contract.ts";
import { ReadSubspaceIssueLive } from "../../src/abilities/read-subspace-issue/live.ts";
import { UpdateSubspaceIssue } from "../../src/abilities/update-subspace-issue/contract.ts";
import { UpdateSubspaceIssueLive } from "../../src/abilities/update-subspace-issue/live.ts";
import { AppConfig } from "../../src/config/index.ts";
import { RunLog } from "../../src/runs/index.ts";
import { NewSubspaceIssue, Subspace } from "../../src/subspace/index.ts";
import { serve } from "../fixtures/linear.ts";
import { subspaceServer, TOKEN } from "../fixtures/subspace.ts";

const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "suco-subspace-"));
afterAll(() => {
  rmSync(directory, { recursive: true });
});

type Settings = Readonly<Record<string, string>>;

/** The Subspace abilities with these settings, and no others. */
const abilitiesWith = (env: Settings) =>
  EnsureSubspaceIssueLive.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        FindSubspaceIssuesLive.layer,
        ReadSubspaceIssueLive.layer,
        CreateSubspaceIssueLive.layer,
        UpdateSubspaceIssueLive.layer,
        CommentOnSubspaceIssueLive.layer,
      ),
    ),
    Layer.provide([
      Subspace.layer,
      RunLog.layerNoop,
      SecureRandom.layerWebCrypto,
    ]),
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
    Layer.provide([AppConfig.layer, FetchHttpClient.layer, BunServices.layer]),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({ env: { SUBSPACE_HOME: directory, ...env } }),
      ),
    ),
  );

const connected = (url: string) =>
  abilitiesWith({ SUBSPACE_API_URL: url, SUBSPACE_TOKEN: TOKEN });

const disk = { project: "NAV", title: "Disk is full", summary: "On db-1" };

test("a new issue says who wrote it, and is found in its own project", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, issues, server } = yield* subspaceServer;
      yield* Effect.gen(function* () {
        const createIssue = yield* CreateSubspaceIssue;
        const findIssues = yield* FindSubspaceIssues;

        const issue = yield* createIssue({
          ...disk,
          description: "- **db-1**",
          agent: "Claude Opus 5.6",
        });
        expect(issue).toMatchObject({ identifier: "NAV-1", version: 1 });
        yield* createIssue({ ...disk, project: "OPS" });
        server.kind = "agent";
        yield* createIssue({ ...disk, project: "OPS", description: "Mine" });
        expect(issues.map(({ description }) => description)).toEqual([
          "**On behalf of Ada (Claude Opus 5.6):**\n\n- **db-1**",
          "**On behalf of Ada (Suco):**\n\nOn db-1",
          "Mine",
        ]);

        expect(yield* findIssues({ project: "nav", query: "disk" })).toEqual({
          issues: [issue],
          next: null,
        });
        expect((yield* findIssues({ mine: true })).issues).toEqual([]);
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

test("an answer that gets lost does not create a second issue", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, issues, sent, server } = yield* subspaceServer;
      yield* Effect.gen(function* () {
        const createIssue = yield* CreateSubspaceIssue;
        server.lost = 2;
        expect((yield* createIssue(disk)).identifier).toBe("NAV-1");
        expect(sent).toHaveLength(3);
        expect(issues).toHaveLength(1);

        // The same words in a later call are a new issue.
        expect((yield* createIssue(disk)).identifier).toBe("NAV-2");

        server.lost = 1;
        const comment = yield* CommentOnSubspaceIssue;
        const error = yield* Effect.flip(
          comment({ issue: "NAV-1", body: "Done" }),
        );
        expect(error).toMatchObject({
          _tag: "SubspaceUnavailable",
          reason: "Subspace is busy.",
        });
        expect(sent).toHaveLength(5);
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

test("ensure-subspace-issue creates an issue only if none is open", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, issues } = yield* subspaceServer;
      yield* Effect.gen(function* () {
        const createIssue = yield* CreateSubspaceIssue;
        const ensureIssue = yield* EnsureSubspaceIssue;
        const updateIssue = yield* UpdateSubspaceIssue;
        const report = ensureIssue({ ...disk, title: "DISK is full" }).pipe(
          Effect.map(({ issue, created }) => [issue.identifier, created]),
        );

        yield* createIssue(disk);
        // These have the title in their text, and fill the first page.
        yield* createIssue({
          ...disk,
          title: "Another",
          description: "Disk is full",
        }).pipe(Effect.replicateEffect(50));
        expect(yield* report).toEqual(["NAV-1", false]);
        expect(issues).toHaveLength(51);

        yield* updateIssue({ issue: "NAV-1", version: 1, state: "done" });
        expect(yield* report).toEqual(["NAV-52", true]);
        expect(yield* report).toEqual(["NAV-52", false]);
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

test("an update changes only what it names, and only the version it is for", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, sent } = yield* subspaceServer;
      yield* Effect.gen(function* () {
        const findIssues = yield* FindSubspaceIssues;
        const updateIssue = yield* UpdateSubspaceIssue;
        yield* (yield* CreateSubspaceIssue)(disk);
        const issue = "NAV-1";

        expect(
          yield* updateIssue({
            issue,
            version: 1,
            state: "In Progress",
            assignee: "Lovelace",
          }),
        ).toMatchObject({
          version: 2,
          title: "Disk is full",
          state: { name: "In progress" },
          assignee: { displayName: "Ada" },
        });
        expect(Object.keys(sent.at(-1) ?? {}).toSorted()).toEqual([
          "assigneeId",
          "stateId",
          "version",
        ]);
        expect((yield* findIssues({ mine: true })).issues).toHaveLength(1);

        const refused = yield* Effect.all([
          Effect.flip(updateIssue({ issue, version: 1, title: "Old" })),
          Effect.flip(updateIssue({ issue, version: 2, state: "Later" })),
          Effect.flip(updateIssue({ issue, version: 2, assignee: "bob" })),
        ]);
        expect(refused).toMatchObject([
          { _tag: "SubspaceRefused", status: 409 },
          {
            _tag: "SubspaceStateNotFound",
            states: ["Todo", "In progress", "Done"],
          },
          { _tag: "SubspaceUserNotFound", username: "bob" },
        ]);

        const free = yield* updateIssue({ issue, version: 2, assignee: null });
        expect(free.assignee).toBeNull();
        const mine = yield* updateIssue({ issue, version: 3, assignee: "me" });
        expect(mine.assignee).toMatchObject({ displayName: "Ada" });

        yield* (yield* CreateSubspaceIssue)({ ...disk, type: "tracker" });
        const readIssue = yield* ReadSubspaceIssue;
        yield* updateIssue({
          issue,
          version: 4,
          parent: "NAV-2",
          description: "New",
          agent: "Claude Opus 5.6",
        });
        expect(yield* readIssue({ issue })).toMatchObject({
          parent: "NAV-2",
          description: "**On behalf of Ada (Claude Opus 5.6):**\n\nNew",
        });
        yield* updateIssue({ issue, version: 5, parent: null });
        expect((yield* readIssue({ issue })).parent).toBeNull();
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

test("a text that Subspace refuses is not sent", () => {
  const isIssue = Schema.is(NewSubspaceIssue);
  expect(isIssue({ ...disk, description: "- one\n\n\t- two\n" })).toBe(true);
  for (const wrong of [
    { title: "Disk\nis full" },
    { title: "Disk\tis full" },
    { title: "Disk is full " },
    { summary: "" },
    { description: " \n " },
  ]) {
    expect(isIssue({ ...disk, ...wrong })).toBe(false);
  }
});

test("an issue is read with its parent, children and comments", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url } = yield* subspaceServer;
      yield* Effect.gen(function* () {
        const createIssue = yield* CreateSubspaceIssue;
        const readIssue = yield* ReadSubspaceIssue;
        const comment = yield* CommentOnSubspaceIssue;
        const tracker = yield* createIssue({ ...disk, type: "tracker" });
        const child = yield* createIssue({ ...disk, parent: "NAV-1" });
        yield* comment({ issue: "NAV-2", body: "Look", needsAttention: true });
        yield* comment({ issue: "NAV-2", body: "Again" }).pipe(
          Effect.replicateEffect(50),
        );

        expect(yield* readIssue({ issue: "NAV-1" })).toMatchObject({
          issue: tracker,
          parent: null,
          children: [child],
        });
        const first = yield* readIssue({ issue: "NAV-2" });
        expect(first).toMatchObject({ issue: child, parent: "NAV-1" });
        expect(first.comments).toHaveLength(50);
        expect(first.comments[0]).toMatchObject({
          actualAuthor: { displayName: "Ada" },
          body: "**On behalf of Ada (Suco):**\n\nLook",
        });
        const last = yield* readIssue({
          issue: "NAV-2",
          commentsAfter: String(first.nextComments),
        });
        expect(last.comments).toHaveLength(1);
        expect(last.nextComments).toBeNull();

        const missing = yield* Effect.flip(readIssue({ issue: "NAV-9" }));
        expect(missing).toMatchObject({ status: 404 });
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

/** Why a search with these settings fails. */
const failureWith = (env: Settings) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip((yield* FindSubspaceIssues)({}));
    return [error._tag, error.reason];
  }).pipe(Effect.provide(abilitiesWith(env)));

test("a token goes only to a safe address, and a wrong one is refused", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url } = yield* subspaceServer;
      expect(
        yield* failureWith({ SUBSPACE_API_URL: url, SUBSPACE_TOKEN: "wrong" }),
      ).toEqual([
        "SubspaceRefused",
        "The bearer access token is invalid or expired.",
      ]);
      for (const address of [
        "http://subspace.example",
        "http://localhost.example",
        "ftp://localhost",
        "subspace",
      ]) {
        const env = { SUBSPACE_API_URL: address, SUBSPACE_TOKEN: TOKEN };
        expect(yield* failureWith(env)).toEqual([
          "SubspaceNotConnected",
          "The address of Subspace must start with https, or be one of this computer",
        ]);
      }
    }).pipe(Effect.scoped),
  ));

test.each([
  ["a page of a proxy", "<h1>Bad gateway</h1>", 502, "HTTP 502"],
  ["another form", "{}", 200, expect.stringContaining("does not know")],
])("an answer with %s is not an answer", (_, text, status, reason) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const url = yield* serve(() => new Response(text, { status }));
      expect(
        yield* failureWith({ SUBSPACE_API_URL: url, SUBSPACE_TOKEN: TOKEN }),
      ).toEqual(["SubspaceUnavailable", reason]);
    }).pipe(Effect.scoped),
  ),
);

test("Suco does not wait longer than 15 seconds", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const asked = Promise.withResolvers<void>();
      const url = yield* serve(() => {
        asked.resolve();
        return new Promise(() => {});
      });
      const waiting = yield* failureWith({
        SUBSPACE_API_URL: url,
        SUBSPACE_TOKEN: TOKEN,
      }).pipe(Effect.forkChild);
      yield* Effect.promise(() => asked.promise);
      yield* TestClock.adjust("15 seconds");
      expect(yield* Fiber.join(waiting)).toEqual([
        "SubspaceUnavailable",
        "Subspace did not answer in 15 seconds",
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

/** Install a helper of Subspace that signs in like this, and get its folder. */
const helperThat = (name: string, signIn: string) => {
  const home = join(directory, name);
  mkdirSync(join(home, "bin"), { recursive: true });
  writeFileSync(
    join(home, "bin", "subspace_token.mjs"),
    `export class TokenError extends Error {}
     export const loadSettings = async () => ({ apiUrl: process.env.TEST_URL });
     export const accessToken = async () => { ${signIn} };`,
  );
  return home;
};

/** Run an ability in a process of its own, as an agent does. */
const run = async (env: Settings, name: string, input: object) => {
  const suco = Bun.spawn(
    [MAIN, "run", name, "--input", JSON.stringify(input)],
    {
      cwd: directory,
      env: {
        PATH: process.env["PATH"],
        HOME: directory,
        SUCO_DATA: "memory",
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(suco.stdout).text(),
    new Response(suco.stderr).text(),
  ]);
  return stdout + stderr;
};

test("each request gets a new token from the helper of Subspace", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, issues, server } = yield* subspaceServer;
      const used: Array<string> = [];
      server.accepts = (token) => {
        const isNew = token.startsWith("signed-") && !used.includes(token);
        used.push(token);
        return isNew;
      };
      const home = helperThat(
        "paired",
        "return `signed-${crypto.randomUUID()}`;",
      );
      const output = yield* Effect.promise(() =>
        run(
          { SUBSPACE_HOME: home, TEST_URL: url },
          "ensure-subspace-issue",
          disk,
        ),
      );
      expect(output).toContain('"identifier": "NAV-1"');
      expect(issues).toHaveLength(1);
      // The search, the project, the name of the user, and the new issue.
      expect(used).toHaveLength(4);
      expect(used.some((token) => output.includes(token))).toBe(false);
    }).pipe(Effect.scoped),
  ));

test.each([
  ["nobody signed in", "throw new TokenError('Run --login');", "Run --login"],
  [
    "it breaks",
    "throw new Error('with a hidden-token');",
    "The helper of Subspace failed",
  ],
  ["it gives nothing", "return undefined;", "gave no token"],
])("the helper of Subspace can fail: %s", async (name, signIn, reason) => {
  const home = helperThat(name, signIn);
  const env = { SUBSPACE_HOME: home, TEST_URL: "http://127.0.0.1:9" };
  const output = await run(env, "find-subspace-issues", {});
  expect(output).toContain("SubspaceNotConnected");
  expect(output).toContain(reason);
  expect(output).not.toContain("hidden-token");
});

test("a token of the helper also goes only to a safe address", async () => {
  const home = helperThat("far", "return 'hidden-token';");
  const env = { SUBSPACE_HOME: home, TEST_URL: "http://subspace.example" };
  const output = await run(env, "find-subspace-issues", {});
  expect(output).toContain("must start with https");
  expect(output).not.toContain("hidden-token");
});

test("without Subspace, the error says how to connect", async () => {
  const output = await run({}, "find-subspace-issues", {});
  expect(output).toContain("Subspace is not set up on this computer");
});
