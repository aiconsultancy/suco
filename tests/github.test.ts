import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Duration, Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import {
  type Pull,
  waitForChecks,
} from "../abilities/github/wait-for-github-checks/run.ts";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

/** Imitation of `gh` backed by state files in `FAKES`. */
const FAKE_GH = `#!${process.execPath}
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const dir = process.env.FAKES;
const args = process.argv.slice(2);
appendFileSync(dir + "/log", JSON.stringify({ host: process.env.GH_HOST, args }) + "\\n");
const state = JSON.parse(readFileSync(dir + "/state.json", "utf8"));
const give = (v) => { console.log(JSON.stringify(v)); process.exit(0); };
const fail = (t) => { console.error(t); process.exit(1); };

if (args[0] === "api") {
  const endpoint = args.find((a) => a.startsWith("repos/")) ?? "";
  const parts = endpoint.split("/");
  const repo = parts[1] + "/" + parts[2];
  if (!(repo in state.repos)) fail("gh: Not Found (HTTP 404)");
  if (state.errorText === "crash") process.kill(process.pid, "SIGKILL");
  if (state.errorStatus) {
    fail(state.errorText ?? ("gh: Error (HTTP " + state.errorStatus + ")"));
  }
  if (state.breaks) fail("gh: Server Error (HTTP 502)");
  {
    const fields = args.filter((a) => a.startsWith("--raw-field=")).map((a) => a.slice(12));
    const title = fields.find((f) => f.startsWith("title="))?.slice(6) ?? "";
    const num = state.repos[repo].nextIssueNumber;
    state.repos[repo].nextIssueNumber = num + 1;
    const created = { number: num, title, html_url: "https://github.com/" + repo + "/issues/" + num };
    state.repos[repo].items.push(created);
    writeFileSync(dir + "/state.json", JSON.stringify(state));
    give(created);
  }
}

if (args[0] === "issue" && args[1] === "list") {
  const value = (name) => args.find((a) => a.startsWith("--" + name + "="))?.slice(name.length + 3);
  const all = state.repos[value("repo")]?.items;
  if (!all) fail("GraphQL: Could not resolve to a Repository with the name '" + value("repo") + "'. (repository)");
  give(all.filter((i) => !i.pull_request).slice(0, Number(value("limit"))).map((i) => ({ number: i.number, title: i.title, url: i.html_url })));
}

if (args[0] === "pr" && args[1] === "view") {
  const repo = args.find((a) => a.startsWith("--repo=")).slice(7);
  const num = String(args[2]);
  if (!(repo in state.repos)) fail("Could not resolve to a Repository");
  const seq = state.repos[repo].prViews[num];
  if (!seq) fail("no pull requests found for " + num);
  const calls = state.prCalls[num] ?? 0;
  state.prCalls[num] = calls + 1;
  writeFileSync(dir + "/state.json", JSON.stringify(state));
  give(seq[Math.min(calls, seq.length - 1)]);
}

fail("unexpected gh args: " + args.join(" "));
`;

const folder = mkdtempSync(join(tmpdir(), "suco-github-"));

const write = (name: string, text: string) => {
  mkdirSync(dirname(join(folder, name)), { recursive: true });
  writeFileSync(join(folder, name), text);
};

const makeState = () => {
  const prCalls: Record<string, number> = {};
  const errorText: string | null = null;
  const state: {
    breaks: boolean;
    errorStatus: number;
    errorText: string | null;
    prCalls: Record<string, number>;
    repos: Record<
      string,
      {
        nextIssueNumber: number;
        items: Array<Record<string, unknown>>;
        prViews: Record<string, ReadonlyArray<Record<string, unknown>>>;
      }
    >;
  } = {
    breaks: false,
    errorStatus: 0,
    errorText,
    prCalls,
    repos: {
      "acme/api": {
        nextIssueNumber: 200,
        items: [
          // Page 1: 99 filler issues + 1 PR with matching title (must be ignored).
          ...Array.from({ length: 99 }, (_, i) => ({
            number: i + 1,
            title: `Other ${String(i + 1)}`,
            html_url: `https://github.com/acme/api/issues/${String(i + 1)}`,
          })),
          {
            number: 100,
            title: "Disk full",
            html_url: "https://github.com/acme/api/pull/100",
            pull_request: {
              url: "https://api.github.com/repos/acme/api/pulls/100",
            },
          },
          // Page 2: real open issue.
          {
            number: 101,
            title: "Memory leak",
            html_url: "https://github.com/acme/api/issues/101",
          },
        ],
        prViews: {
          "7": [
            {
              headRefOid: "sha-1",
              statusCheckRollup: [
                {
                  __typename: "CheckRun",
                  name: "ci",
                  status: "COMPLETED",
                  conclusion: "SUCCESS",
                  startedAt: "2026-12-26T10:00:00Z",
                  workflowName: "",
                  detailsUrl: "",
                },
                {
                  __typename: "CheckRun",
                  name: "optional",
                  status: "COMPLETED",
                  conclusion: "SKIPPED",
                  workflowName: "",
                  detailsUrl: "https://github.com/acme/api/runs/2",
                  startedAt: "2026-12-26T10:00:00Z",
                },
              ],
            },
          ],
        },
      },
      "acme/huge": {
        nextIssueNumber: 2000,
        items: Array.from({ length: 1001 }, (_, i) => ({
          number: i + 1,
          title: `Issue ${String(i + 1)}`,
          html_url: `https://github.com/acme/huge/issues/${String(i + 1)}`,
        })),
        prViews: {},
      },
    },
  };
  return state;
};

const runAbility = (
  name: string,
  input: Readonly<Record<string, unknown>>,
  extraEnv: Readonly<Record<string, string>> = {},
) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [process.execPath, MAIN, "run", name, "--input", "-"],
    {
      cwd: folder,
      env: {
        PATH: `${folder}:${process.env["PATH"] ?? ""}`,
        HOME: folder,
        FAKES: folder,
        SUCO_DATA: "memory",
        GH_HOST: "ghe.internal.example",
        ...extraEnv,
      },
      stdin: new TextEncoder().encode(JSON.stringify(input)),
    },
  );
  const raw = String(exitCode === 0 ? stdout : stderr);
  const output: unknown = JSON.parse(raw);
  return { exitCode, output };
};

beforeEach(() => {
  rmSync(folder, { recursive: true, force: true });
  write("gh", FAKE_GH);
  chmodSync(join(folder, "gh"), 0o755);
  write("state.json", JSON.stringify(makeState()));
  write("log", "");
  addFor(folder, "github");
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

test("ensure-github-issue scans pages, ignores PRs, enforces limit and duplicates, and pins GH_HOST", () => {
  // Finds open issue on page 2 case-insensitively without POST.
  const found = runAbility("ensure-github-issue", {
    repository: "acme/api",
    title: "  MEMORY LEAK ",
  });
  expect(found.exitCode).toBe(0);
  expect(found.output).toEqual({
    number: 101,
    url: "https://github.com/acme/api/issues/101",
    changed: false,
  });
  const logLines = readFileSync(join(folder, "log"), "utf8").trim().split("\n");
  expect(logLines.every((l) => l.includes('"host":"github.com"'))).toBe(true);
  expect(logLines.some((l) => l.includes('"api"'))).toBe(false);

  // Pull request #100 has title "Disk full" but must not stop issue creation.
  const created = runAbility("ensure-github-issue", {
    repository: "acme/api",
    title: "Disk full",
    body: "On db-1",
    labels: ["ops"],
  });
  expect(created.exitCode).toBe(0);
  expect(created.output).toEqual({
    number: 200,
    url: "https://github.com/acme/api/issues/200",
    changed: true,
  });

  // Second call returns changed: false.
  const second = runAbility("ensure-github-issue", {
    repository: "acme/api",
    title: "disk full",
  });
  expect(second.exitCode).toBe(0);
  expect(second.output).toEqual({
    number: 200,
    url: "https://github.com/acme/api/issues/200",
    changed: false,
  });

  // Exceeding 1000 open items fails without writing.
  const huge = runAbility("ensure-github-issue", {
    repository: "acme/huge",
    title: "New alert",
  });
  expect(huge.exitCode).toBe(1);
  expect(huge.output).toMatchObject({
    error: { _tag: "GithubFailed", reason: expect.stringContaining("1000") },
  });

  // Duplicate open issues fail without writing.
  const st = JSON.parse(readFileSync(join(folder, "state.json"), "utf8"));
  st.repos["acme/api"].items.push({
    number: 201,
    title: "Memory leak",
    html_url: "https://github.com/acme/api/issues/201",
  });
  writeFileSync(join(folder, "state.json"), JSON.stringify(st));
  const dup = runAbility("ensure-github-issue", {
    repository: "acme/api",
    title: "Memory leak",
  });
  expect(dup.exitCode).toBe(1);
  expect(dup.output).toMatchObject({
    error: {
      _tag: "GithubFailed",
      reason: expect.stringContaining("More than one open issue"),
    },
  });
}, 60_000);

test("repository validation, error clipping, and end-to-end wait-for-github-checks", () => {
  for (const bad of [
    "-owner/repo",
    "owner/-repo",
    "./repo",
    "../repo",
    "owner/..",
    "owner/.",
    "onlyname",
  ]) {
    const res = runAbility("ensure-github-issue", {
      repository: bad,
      title: "x",
    });
    expect(res.exitCode, bad).toBe(1);
    expect(res.output, bad).toMatchObject({ _tag: "InvalidAbilityInput" });
  }

  // Passed PR with a skipped check reports passed and lists only the non-passing check.
  const passed = runAbility("wait-for-github-checks", {
    repository: "acme/api",
    number: 7,
  });
  expect(passed.exitCode).toBe(0);
  expect(passed.output).toEqual({
    commit: "sha-1",
    status: "passed",
    checks: [
      {
        name: "optional",
        state: "skipped",
        url: "https://github.com/acme/api/runs/2",
      },
    ],
  });

  // Nobody knows if GitHub made the issue before it failed.
  const st = makeState();
  st.breaks = true;
  writeFileSync(join(folder, "state.json"), JSON.stringify(st));
  expect(
    runAbility("ensure-github-issue", { repository: "acme/api", title: "x" }),
  ).toMatchObject({
    output: {
      error: {
        _tag: "GithubUncertain",
        reason: expect.stringContaining("HTTP 502"),
      },
    },
  });
  // Also if gh crashed. But if there is no gh, nothing has changed.
  st.errorText = "crash";
  writeFileSync(join(folder, "state.json"), JSON.stringify(st));
  const input = { repository: "acme/api", title: "x" };
  expect(runAbility("ensure-github-issue", input)).toMatchObject({
    output: {
      error: {
        _tag: "GithubUncertain",
        reason: expect.stringContaining("Stopped by SIGKILL"),
      },
    },
  });
  expect(
    runAbility("ensure-github-issue", input, { PATH: join(folder, "none") }),
  ).toMatchObject({
    output: {
      error: {
        _tag: "GithubFailed",
        reason: expect.stringContaining("Get gh from"),
      },
    },
  });
  // 422 is refused (GithubFailed); 408 timeout and text without HTTP status are uncertain (GithubUncertain).
  st.breaks = false;
  st.errorStatus = 422;
  st.errorText = "gh: Validation Failed (HTTP 422)";
  writeFileSync(join(folder, "state.json"), JSON.stringify(st));
  expect(
    runAbility("ensure-github-issue", { repository: "acme/api", title: "x" }),
  ).toMatchObject({ output: { error: { _tag: "GithubFailed" } } });

  // gh can say more after the status.
  st.errorStatus = 403;
  st.errorText =
    'gh: Forbidden (HTTP 403)\ngh: This API operation needs the "repo" scope.';
  writeFileSync(join(folder, "state.json"), JSON.stringify(st));
  expect(
    runAbility("ensure-github-issue", { repository: "acme/api", title: "x" }),
  ).toMatchObject({ output: { error: { _tag: "GithubFailed" } } });

  // The text of GitHub can have another status. The last one is from gh.
  st.errorStatus = 502;
  st.errorText = "gh: The other service said no (HTTP 403)\n(HTTP 502)";
  writeFileSync(join(folder, "state.json"), JSON.stringify(st));
  expect(
    runAbility("ensure-github-issue", { repository: "acme/api", title: "x" }),
  ).toMatchObject({ output: { error: { _tag: "GithubUncertain" } } });

  st.errorStatus = 408;
  st.errorText = "gh: Request Timeout (HTTP 408)";
  writeFileSync(join(folder, "state.json"), JSON.stringify(st));
  expect(
    runAbility("ensure-github-issue", { repository: "acme/api", title: "x" }),
  ).toMatchObject({ output: { error: { _tag: "GithubUncertain" } } });

  st.errorStatus = 500;
  st.errorText = "gh: please run gh auth login later";
  writeFileSync(join(folder, "state.json"), JSON.stringify(st));
  expect(
    runAbility("ensure-github-issue", { repository: "acme/api", title: "x" }),
  ).toMatchObject({ output: { error: { _tag: "GithubUncertain" } } });

  expect(
    runAbility("ensure-github-issue", { repository: "acme/none", title: "x" }),
  ).toMatchObject({
    output: {
      error: {
        _tag: "GithubFailed",
        reason: expect.stringContaining("Could not resolve"),
      },
    },
  });
}, 60_000);

const run = (
  name: string,
  status: string,
  conclusion: string,
  startedAt = "2026-12-26T10:00:00Z",
  workflowName = "",
) => ({
  __typename: "CheckRun" as const,
  name,
  status,
  conclusion,
  startedAt,
  workflowName,
  detailsUrl: "",
});

const ctx = (context: string, state: string) => ({
  __typename: "StatusContext" as const,
  context,
  state,
  targetUrl: "",
  startedAt: "2026-12-26T10:00:00Z",
});

const runWait = (
  views: ReadonlyArray<typeof Pull.Type>,
  opts: {
    readonly expected?: ReadonlyArray<string>;
    readonly timeoutSeconds?: number;
    readonly pollSeconds?: number;
  } = {},
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const count = yield* Ref.make(0);
      const fiber = yield* Effect.forkChild(
        waitForChecks(
          Ref.getAndUpdate(count, (n) => n + 1).pipe(
            Effect.map(
              (n) =>
                views[Math.min(n, views.length - 1)] ?? {
                  headRefOid: "sha-1",
                  statusCheckRollup: [],
                },
            ),
          ),
          opts.expected ?? [],
          opts.timeoutSeconds ?? 60,
          opts.pollSeconds ?? 10,
        ),
      );
      yield* TestClock.adjust("120 seconds");
      return {
        result: yield* Fiber.join(fiber),
        calls: yield* Ref.get(count),
      };
    }).pipe(Effect.provide(TestClock.layer())),
  );

test("waitForChecks handles expected checks, grace period, new commits, unstarted reruns, and same-name run+status", async () => {
  // 1. Expected check missing at first stays waiting until it appears and passes.
  const withExpected = await runWait(
    [
      {
        headRefOid: "sha-1",
        statusCheckRollup: [run("lint", "COMPLETED", "SUCCESS")],
      },
      {
        headRefOid: "sha-1",
        statusCheckRollup: [
          run("lint", "COMPLETED", "SUCCESS"),
          run("test", "COMPLETED", "NEUTRAL"),
        ],
      },
    ],
    { expected: ["test"] },
  );
  expect(withExpected.calls).toBe(2);
  expect(withExpected.result).toEqual({
    commit: "sha-1",
    status: "passed",
    checks: [{ name: "test", state: "neutral" }],
  });

  // 2. Without expected, empty checks waits through grace period before returning "no checks".
  const noChecks = await runWait(
    [{ headRefOid: "sha-1", statusCheckRollup: [] }],
    { timeoutSeconds: 60, pollSeconds: 10 },
  );
  expect(noChecks.calls).toBe(4);
  expect(noChecks.result).toEqual({
    commit: "sha-1",
    status: "no checks",
    checks: [],
  });

  // 3. New commit stops waiting with "new commit".
  // Its checks do not matter, also if an expected name fits to two of them now.
  const newCommit = await runWait(
    [
      {
        headRefOid: "sha-1",
        statusCheckRollup: [run("ci", "IN_PROGRESS", "")],
      },
      {
        headRefOid: "sha-2",
        statusCheckRollup: [
          run("ci", "QUEUED", "", "", "Unit"),
          run("ci", "QUEUED", "", "", "Deploy"),
        ],
      },
    ],
    { expected: ["ci"] },
  );
  expect(newCommit.calls).toBe(2);
  expect(newCommit.result).toEqual({
    commit: "sha-2",
    status: "new commit",
    checks: [],
  });

  // 4. Unstarted rerun (Go zero timestamp 0001-01-01T00:00:00Z) beats older completed SUCCESS run.
  const rerun = await runWait(
    [
      {
        headRefOid: "sha-1",
        statusCheckRollup: [
          run("ci", "COMPLETED", "SUCCESS", "2026-12-26T10:00:00Z"),
          run("ci", "QUEUED", "", "0001-01-01T00:00:00Z"),
        ],
      },
      {
        headRefOid: "sha-1",
        statusCheckRollup: [
          run("ci", "COMPLETED", "SUCCESS", "2026-12-26T10:00:00Z"),
          run("ci", "COMPLETED", "FAILURE", "2026-12-26T10:05:00Z"),
        ],
      },
    ],
    { timeoutSeconds: 30, pollSeconds: 10 },
  );
  expect(rerun.calls).toBe(2);
  expect(rerun.result).toEqual({
    commit: "sha-1",
    status: "failed",
    checks: [{ name: "ci", state: "failure" }],
  });

  // 5. Same-name checks in two workflows are kept apart and include the workflow name.
  const twoWorkflows = await runWait([
    {
      headRefOid: "sha-1",
      statusCheckRollup: [
        run("test", "COMPLETED", "FAILURE", "2026-12-26T10:00:00Z", "Unit"),
        run("test", "COMPLETED", "SUCCESS", "2026-12-26T10:05:00Z", "Deploy"),
      ],
    },
  ]);
  expect(twoWorkflows.calls).toBe(1);
  expect(twoWorkflows.result).toEqual({
    commit: "sha-1",
    status: "failed",
    checks: [{ name: "Unit / test", state: "failure" }],
  });

  // 6. CheckRun and StatusContext with the same name are tracked as two separate checks.
  const both = await runWait([
    {
      headRefOid: "sha-1",
      statusCheckRollup: [
        run("build", "COMPLETED", "FAILURE", "2026-12-26T10:00:00Z"),
        ctx("build", "SUCCESS"),
      ],
    },
  ]);
  expect(both.calls).toBe(1);
  expect(both.result).toEqual({
    commit: "sha-1",
    status: "failed",
    checks: [{ name: "build", state: "failure" }],
  });

  // 7. Missing expected check at timeout returns timed out with waiting entry.
  const timedOut = await runWait(
    [{ headRefOid: "sha-1", statusCheckRollup: [] }],
    { expected: ["required-ci"], timeoutSeconds: 20, pollSeconds: 10 },
  );
  expect(timedOut.result).toEqual({
    commit: "sha-1",
    status: "timed out",
    checks: [{ name: "required-ci", state: "waiting" }],
  });

  // 8. Expected name must match exactly, not as a suffix of another check name.
  const noSuffixMatch = await runWait(
    [
      {
        headRefOid: "sha-1",
        statusCheckRollup: [
          run(
            "unit-test",
            "COMPLETED",
            "SUCCESS",
            "2026-12-26T10:00:00Z",
            "other",
          ),
        ],
      },
    ],
    { expected: ["test"], timeoutSeconds: 10, pollSeconds: 10 },
  );
  expect(noSuffixMatch.result).toEqual({
    commit: "sha-1",
    status: "timed out",
    checks: [{ name: "test", state: "waiting" }],
  });

  // 9. Expected short name matching two workflows fails with both full names.
  const ambiguous = await waitForChecks(
    Effect.succeed({
      headRefOid: "sha-1",
      statusCheckRollup: [
        run("test", "COMPLETED", "SUCCESS", "2026-12-26T10:00:00Z", "Unit"),
        run("test", "COMPLETED", "SUCCESS", "2026-12-26T10:00:00Z", "Deploy"),
      ],
    }),
    ["test"],
    10,
    5,
  ).pipe(Effect.flip, Effect.provide(TestClock.layer()), Effect.runPromise);
  expect(ambiguous).toMatchObject({
    _tag: "GithubFailed",
    reason: expect.stringMatching(
      /Unit \/ test.*Deploy \/ test|Deploy \/ test.*Unit \/ test/u,
    ),
  });

  // 10. Commit remembered from the very first empty response catches a new commit during patience.
  const earlyNewCommit = await runWait(
    [
      { headRefOid: "sha-1", statusCheckRollup: [] },
      {
        headRefOid: "sha-2",
        statusCheckRollup: [run("ci", "COMPLETED", "SUCCESS")],
      },
    ],
    { timeoutSeconds: 60, pollSeconds: 10 },
  );
  expect(earlyNewCommit.calls).toBe(2);
  expect(earlyNewCommit.result).toEqual({
    commit: "sha-2",
    status: "new commit",
    checks: [],
  });

  // 11. Single time limit stops within timeoutSeconds=1 both between polls and during a slow gh call.
  const oneSecond = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        waitForChecks(
          Effect.succeed({
            headRefOid: "sha-1",
            statusCheckRollup: [run("ci", "IN_PROGRESS", "")],
          }),
          [],
          1,
          15,
        ),
      );
      yield* TestClock.adjust("1 second");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  expect(oneSecond).toEqual({
    commit: "sha-1",
    status: "timed out",
    checks: [{ name: "ci", state: "in_progress" }],
  });

  const slowSecondCall = await Effect.runPromise(
    Effect.gen(function* () {
      const count = yield* Ref.make(0);
      const fiber = yield* Effect.forkChild(
        waitForChecks(
          Ref.getAndUpdate(count, (n) => n + 1).pipe(
            Effect.flatMap((n) =>
              n === 0
                ? Effect.succeed({
                    headRefOid: "sha-1",
                    statusCheckRollup: [run("ci", "IN_PROGRESS", "")],
                  })
                : Effect.sleep(Duration.seconds(60)).pipe(
                    Effect.as({
                      headRefOid: "sha-1",
                      statusCheckRollup: [run("ci", "COMPLETED", "SUCCESS")],
                    }),
                  ),
            ),
          ),
          [],
          2,
          1,
        ),
      );
      yield* TestClock.adjust("2 seconds");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  expect(slowSecondCall).toEqual({
    commit: "sha-1",
    status: "timed out",
    checks: [{ name: "ci", state: "in_progress" }],
  });

  // 12. Without a first answer, the commit is not known.
  const noAnswer = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        waitForChecks(Effect.never, ["ci"], 1, 1),
      );
      yield* TestClock.adjust("1 second");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  expect(noAnswer).toEqual({
    commit: null,
    status: "timed out",
    checks: [{ name: "ci", state: "waiting" }],
  });
});
