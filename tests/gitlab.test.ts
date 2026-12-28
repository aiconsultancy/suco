import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigProvider, Effect, Fiber, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { RunLog } from "suco/runs";
import { ReadGitlabPipelineFailure } from "../abilities/gitlab/read-gitlab-pipeline-failure/contract.ts";
import { ReadGitlabPipelineFailureImplementation } from "../abilities/gitlab/read-gitlab-pipeline-failure/run.ts";
import { addFor } from "./fixtures/add.ts";
import { runAbility as runHere } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const TOKEN = "glpat-secret-token-123456";

interface FakeIssue {
  iid: number;
  title: string;
  state: string;
  web_url: string;
}

interface FakeState {
  redirectNext: boolean;
  echoTokenInError: boolean;
  tokenOnLogCut: boolean;
  postFails500: boolean;
  issues: Array<FakeIssue>;
  nextIid: number;
  seenTokens: Array<string | null>;
}

const makeInitialState = (): FakeState => ({
  redirectNext: false,
  echoTokenInError: false,
  tokenOnLogCut: false,
  postFails500: false,
  nextIid: 200,
  seenTokens: [],
  issues: [
    ...Array.from({ length: 100 }, (_, i) => ({
      iid: i + 1,
      title: `Other ${String(i + 1)}`,
      state: "opened",
      web_url: `https://gitlab.example/team/sub/api/-/issues/${String(i + 1)}`,
    })),
    {
      iid: 101,
      title: "Memory leak",
      state: "opened",
      web_url: "https://gitlab.example/team/sub/api/-/issues/101",
    },
    {
      iid: 102,
      title: "Closed alert",
      state: "closed",
      web_url: "https://gitlab.example/team/sub/api/-/issues/102",
    },
  ],
});

let state = makeInitialState();
let server: ReturnType<typeof Bun.serve> | undefined;
let baseUrl = "";
let home = "";

const runAbility = (
  name: string,
  input: object,
  env: Readonly<Record<string, string>>,
) => runHere(name, input, { folder: home, env });

const runWithStdin = async (
  name: string,
  input: Readonly<Record<string, unknown>>,
  env: Readonly<Record<string, string>> = {},
) => {
  const proc = Bun.spawn(
    [process.execPath, MAIN, "run", name, "--input", "-"],
    {
      cwd: home,
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        SUCO_DATA: "memory",
        ...env,
      },
      stdin: new TextEncoder().encode(JSON.stringify(input)),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const text = exitCode === 0 ? stdout : stderr;
  const output: unknown = JSON.parse(text);
  return { exitCode, text, output };
};

const handleRequest = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const token = req.headers.get("private-token");
  state.seenTokens.push(token);

  if (state.redirectNext) {
    state.redirectNext = false;
    return new Response("", {
      status: 302,
      headers: { Location: "https://evil.example/steal?secret=1" },
    });
  }
  if (state.echoTokenInError) {
    state.echoTokenInError = false;
    return Response.json(
      { message: `Invalid token ${token ?? ""}` },
      { status: 401 },
    );
  }

  const prefix = "/api/v4/projects/";
  if (!url.pathname.startsWith(prefix)) {
    return Response.json({ message: "404 Not Found" }, { status: 404 });
  }
  const rest = url.pathname.slice(prefix.length);
  const [encodedProject = "", ...segments] = rest.split("/");
  const project = decodeURIComponent(encodedProject);
  const route = segments.join("/");

  if (project === "team/huge" && route === "issues" && req.method === "GET") {
    const page = Number(url.searchParams.get("page") ?? "1");
    const batch = Array.from({ length: 100 }, (_, i) => ({
      iid: (page - 1) * 100 + i + 1,
      title: `Open ${String((page - 1) * 100 + i + 1)}`,
      web_url: `https://gitlab.example/team/huge/-/issues/${String(i + 1)}`,
    }));
    return Response.json(batch);
  }

  if (project !== "team/sub/api") {
    return Response.json({ message: "404 Project Not Found" }, { status: 404 });
  }

  if (route === "pipelines/101") {
    return Response.json({ status: "failed" });
  }
  if (route === "pipelines/101/jobs") {
    return Response.json([
      {
        id: 501,
        name: "unit-tests",
        failure_reason: "script_failure",
        allow_failure: false,
        web_url: "https://gitlab.example/team/sub/api/-/jobs/501",
      },
      {
        id: 502,
        name: "flaky-check",
        failure_reason: "runner_system_failure",
        allow_failure: true,
        web_url: "https://gitlab.example/team/sub/api/-/jobs/502",
      },
    ]);
  }
  if (route === "pipelines/102") {
    return Response.json({ status: "failed" });
  }
  if (route === "pipelines/102/jobs") {
    return Response.json(
      Array.from({ length: 11 }, (_, i) => ({
        id: 600 + i,
        name: `job-${String(i)}`,
        failure_reason: "script_failure",
        allow_failure: false,
        web_url: `https://gitlab.example/team/sub/api/-/jobs/${String(600 + i)}`,
      })),
    );
  }
  if (route === "jobs/501/trace") {
    if (state.tokenOnLogCut) {
      // Place the token right across the 4000-character cut boundary.
      return new Response(`prefix ${TOKEN}${"A".repeat(3992)}END`);
    }
    return new Response(
      `PASSWORD=n0body\n${"A".repeat(4500)}\nDB_PASSWORD=n0body 10.0.0.5 refused\n`,
    );
  }
  if (route === "jobs/502/trace") {
    return Response.json({ message: "403 Forbidden" }, { status: 403 });
  }

  if (route === "issues" && req.method === "GET") {
    const perPage = Number(url.searchParams.get("per_page") ?? "100");
    const page = Number(url.searchParams.get("page") ?? "1");
    const open = state.issues.filter((i) => i.state === "opened");
    const start = (page - 1) * perPage;
    return Response.json(open.slice(start, start + perPage));
  }

  if (route === "issues" && req.method === "POST") {
    if (state.postFails500) {
      state.postFails500 = false;
      return Response.json({ message: "500 Server Error" }, { status: 500 });
    }
    if (token !== TOKEN) {
      return Response.json({ message: "401 Unauthorized" }, { status: 401 });
    }
    const body = Schema.decodeUnknownSync(
      Schema.Struct({
        title: Schema.optionalKey(Schema.String),
        description: Schema.optionalKey(Schema.String),
        labels: Schema.optionalKey(Schema.String),
      }),
    )(await req.json());
    const iid = state.nextIid;
    state.nextIid += 1;
    const created: FakeIssue = {
      iid,
      title: body.title ?? "",
      state: "opened",
      web_url: `https://gitlab.example/team/sub/api/-/issues/${String(iid)}`,
    };
    state.issues.push(created);
    return Response.json(created, { status: 201 });
  }

  return Response.json({ message: "404 Not Found" }, { status: 404 });
};

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-gitlab-"));
  addFor(home, "gitlab");
  server = Bun.serve({ port: 0, fetch: handleRequest });
  baseUrl = `http://127.0.0.1:${String(server.port)}`;
});

beforeEach(() => {
  state = makeInitialState();
});

afterAll(() => {
  void server?.stop(true);
  rmSync(home, { recursive: true, force: true });
});

test("read-gitlab-pipeline-failure omits logs by default, caps logs at 4000 chars, reports unreadable logs and more, and works without token", async () => {
  const withoutLogs = await runWithStdin(
    "read-gitlab-pipeline-failure",
    { project: "team/sub/api", pipelineId: 101 },
    { GITLAB_URL: baseUrl },
  );
  expect(withoutLogs.exitCode).toBe(0);
  expect(withoutLogs.output).toEqual({
    status: "failed",
    failedJobs: [
      {
        id: 501,
        name: "unit-tests",
        failureReason: "script_failure",
        allowFailure: false,
        url: "https://gitlab.example/team/sub/api/-/jobs/501",
      },
      {
        id: 502,
        name: "flaky-check",
        failureReason: "runner_system_failure",
        allowFailure: true,
        url: "https://gitlab.example/team/sub/api/-/jobs/502",
      },
    ],
    more: false,
  });
  expect(state.seenTokens.every((t) => t === null)).toBe(true);

  const many = await runAbility(
    "read-gitlab-pipeline-failure",
    { project: "team/sub/api", pipelineId: 102 },
    { GITLAB_URL: baseUrl },
  );
  expect(many.exitCode).toBe(0);
  expect(many.output).toMatchObject({ more: true });
  expect(
    Schema.decodeUnknownSync(
      Schema.Struct({ failedJobs: Schema.Array(Schema.Unknown) }),
    )(many.output).failedJobs,
  ).toHaveLength(10);

  const withLogs = await runAbility(
    "read-gitlab-pipeline-failure",
    { project: "team/sub/api", pipelineId: 101, logs: true },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(withLogs.exitCode).toBe(0);
  const decoded = Schema.decodeUnknownSync(
    Schema.Struct({
      failedJobs: Schema.Array(
        Schema.Struct({
          log: Schema.optionalKey(Schema.String),
          truncated: Schema.optionalKey(Schema.Boolean),
          problem: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  )(withLogs.output);
  expect(decoded.failedJobs).toEqual([
    {
      log: "\nDB_PASSWORD=<hidden> 10.0.0.5 refused\n".padStart(4000, "A"),
      truncated: true,
    },
    { problem: expect.stringContaining("HTTP 403") },
  ]);

  // Token straddling the 4000-char cut is redacted before slicing so no suffix leaks.
  state.tokenOnLogCut = true;
  const cutSecret = await runAbility(
    "read-gitlab-pipeline-failure",
    { project: "team/sub/api", pipelineId: 101, logs: true },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(cutSecret.exitCode).toBe(0);
  expect(cutSecret.text).not.toContain(TOKEN.slice(-8));
  expect(cutSecret.text).toContain("cted>AAAA");
  state.tokenOnLogCut = false;

  const missing = await runAbility(
    "read-gitlab-pipeline-failure",
    { project: "team/sub/api", pipelineId: 999 },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(missing.exitCode).toBe(1);
  expect(missing.output).toMatchObject({
    error: { _tag: "RequestFailed", status: 404 },
  });
});

test("ensure-gitlab-issue paginates open issues, reports RequestUncertain on 500, and refuses limit or duplicates", async () => {
  const noSecret = await runAbility(
    "ensure-gitlab-issue",
    { project: "team/sub/api", title: "Disk full" },
    { GITLAB_URL: baseUrl },
  );
  expect(noSecret.exitCode).toBe(1);
  expect(noSecret.output).toMatchObject({
    error: { _tag: "SecretMissing", secret: "GITLAB_TOKEN" },
  });

  // Finds page 2 open issue case-insensitively without creating.
  const existing = await runAbility(
    "ensure-gitlab-issue",
    { project: "team/sub/api", title: "  MEMORY LEAK " },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(existing.exitCode).toBe(0);
  expect(existing.output).toEqual({
    iid: 101,
    url: "https://gitlab.example/team/sub/api/-/issues/101",
    changed: false,
  });

  // 500 on POST returns RequestUncertain.
  state.postFails500 = true;
  const uncertain = await runAbility(
    "ensure-gitlab-issue",
    { project: "team/sub/api", title: "Closed alert" },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(uncertain.exitCode).toBe(1);
  expect(uncertain.output).toMatchObject({
    error: { _tag: "RequestUncertain", status: 500 },
  });

  // Closed issue with same title does not match; creates new open issue.
  const created = await runAbility(
    "ensure-gitlab-issue",
    {
      project: "team/sub/api",
      title: "Closed alert",
      description: "Re-opened as new",
      labels: ["ops"],
    },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(created.exitCode).toBe(0);
  expect(created.output).toEqual({
    iid: 200,
    url: "https://gitlab.example/team/sub/api/-/issues/200",
    changed: true,
  });

  // Repeat call sees the newly created open issue.
  const repeat = await runAbility(
    "ensure-gitlab-issue",
    { project: "team/sub/api", title: "closed alert" },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(repeat.exitCode).toBe(0);
  expect(repeat.output).toEqual({
    iid: 200,
    url: "https://gitlab.example/team/sub/api/-/issues/200",
    changed: false,
  });

  // Exceeding 1000 open issues fails without writing.
  const huge = await runAbility(
    "ensure-gitlab-issue",
    { project: "team/huge", title: "New" },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(huge.exitCode).toBe(1);
  expect(huge.output).toMatchObject({
    error: {
      _tag: "GitlabIssueConflict",
      reason: expect.stringContaining("1000"),
    },
  });

  // Duplicate open issues refuse to write.
  state.issues.push({
    iid: 201,
    title: "Memory leak",
    state: "opened",
    web_url: "https://gitlab.example/team/sub/api/-/issues/201",
  });
  const dup = await runAbility(
    "ensure-gitlab-issue",
    { project: "team/sub/api", title: "Memory leak" },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(dup.exitCode).toBe(1);
  expect(dup.output).toMatchObject({
    error: {
      _tag: "GitlabIssueConflict",
      reason: expect.stringContaining("More than one open issue"),
    },
  });
});

test("rejects bad projects or input url, redacts echoed token, and refuses redirects", async () => {
  const extraUrl = await runAbility(
    "read-gitlab-pipeline-failure",
    { project: "team/sub/api", pipelineId: 101, url: baseUrl },
    { GITLAB_URL: baseUrl },
  );
  expect(extraUrl.exitCode).toBe(1);
  expect(extraUrl.output).toMatchObject({ _tag: "InvalidAbilityInput" });

  for (const badProject of [
    "",
    "group/",
    "group//repo",
    "group/re po",
    "..",
    "single",
  ]) {
    const bad = await runAbility(
      "ensure-gitlab-issue",
      { project: badProject, title: "x" },
      { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
    );
    expect(bad.exitCode, badProject).toBe(1);
    expect(bad.output, badProject).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }

  state.echoTokenInError = true;
  const echoed = await runWithStdin(
    "read-gitlab-pipeline-failure",
    { project: "team/sub/api", pipelineId: 101 },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(echoed.exitCode).toBe(1);
  expect(echoed.text).not.toContain(TOKEN);
  expect(echoed.text).toContain("<redacted>");
  expect(echoed.output).toMatchObject({
    error: { _tag: "RequestFailed", status: 401 },
  });

  state.redirectNext = true;
  const redirected = await runAbility(
    "read-gitlab-pipeline-failure",
    { project: "team/sub/api", pipelineId: 101 },
    { GITLAB_URL: baseUrl, GITLAB_TOKEN: TOKEN },
  );
  expect(redirected.exitCode).toBe(1);
  expect(redirected.output).toMatchObject({
    error: {
      _tag: "RequestFailed",
      status: 302,
      reason: expect.stringContaining("redirects"),
    },
  });
});

test("suco/http timeout covers slow response bodies", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const started = Promise.withResolvers<void>();
      const slowBody = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            port: 0,
            fetch: () =>
              new Response(
                new ReadableStream({
                  start(controller) {
                    controller.enqueue(new TextEncoder().encode('{"stat'));
                    started.resolve();
                  },
                }),
                {
                  status: 200,
                  headers: { "content-type": "application/json" },
                },
              ),
          }),
        ),
        (srv) => Effect.promise(() => srv.stop(true)),
      );
      const layer = ReadGitlabPipelineFailureImplementation.layer.pipe(
        Layer.provide(RunLog.layerNoop),
        // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                GITLAB_URL: `http://127.0.0.1:${String(slowBody.port)}`,
                GITLAB_TOKEN: TOKEN,
              },
            }),
          ),
        ),
      );
      const fiber = yield* ReadGitlabPipelineFailure.pipe(
        Effect.flatMap((read) =>
          Effect.flip(read({ project: "team/sub/api", pipelineId: 101 })),
        ),
        Effect.provide(layer),
        Effect.forkChild,
      );
      yield* Effect.promise(() => started.promise);
      yield* TestClock.adjust("30 seconds");
      expect(yield* Fiber.join(fiber)).toMatchObject({
        _tag: "RequestFailed",
        reason: "No answer in 30 seconds",
      });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));
