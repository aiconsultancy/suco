import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";
import { runAbility } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const SCOPE = { context: "staging-west", namespace: "shop" };
const WEB = { ...SCOPE, kind: "deployment", name: "web" };
const PRIVATE = "private-example-credential";
const RESTART = "restart-kubernetes-workload";
const SCALE = "scale-kubernetes-workload";
const INSPECT = "inspect-kubernetes-workloads";
const LOGS = "read-kubernetes-logs";

const KUBECTL = `#!/bin/sh
printf '%s\n' "$*" >>calls
[ "$1" = --context=staging-west ] && [ "$2" = --namespace=shop ] || exit 21
shift 2
error() { cat "$1" >&2; exit 1; }
case "$1" in
  get)
    case "$2" in
      --raw=/api/v1/namespaces/shop)
        [ ! -f missing-namespace ] || error missing-namespace
        echo '{"kind":"Namespace","metadata":{"name":"shop"}}' ;;
      --raw=*/pods\\?limit=40) cat pods ;;
      --raw=*/deployments\\?limit=40) cat deployments ;;
      --raw=*/statefulsets\\?limit=40) cat statefulsets ;;
      --raw=*/daemonsets\\?limit=40) cat daemonsets ;;
      '--raw=/api/v1/namespaces/shop/events?limit=15&fieldSelector=type%3DWarning') cat events ;;
      deployments.apps/web|statefulsets.apps/web|daemonsets.apps/web)
        [ -f workload ] || { echo 'Error from server (NotFound): deployments.apps "web" not found' >&2; exit 1; }
        if [ -f changed ]; then cat after; else cat workload; fi ;;
      *) exit 22 ;;
    esac ;;
  logs)
    [ ! -f log-error ] || error log-error
    for arg do
      if [ "$arg" = --limit-bytes=16384 ]; then head -c 16384 logs; exit; fi
    done
    if [ -f log-warning ]; then cat log-warning >&2; fi
    cat logs ;;
  scale)
    [ "$4" = --resource-version=17 ] || exit 23
    [ ! -f crash ] || kill -KILL $$
    [ ! -f change-error ] || error change-error
    touch changed
    echo "$2 scaled" ;;
  rollout)
    case "$2" in
      restart)
        [ ! -f change-error ] || error change-error
        touch changed
        echo "$3 restarted" ;;
      status)
        [ -f changed ] || exit 25
        [ ! -f status-error ] || error status-error
        echo "$3 successfully rolled out" ;;
      *) exit 24 ;;
    esac ;;
  *) exit 26 ;;
esac
`;

let home = "";
let cwd = "";
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-kubernetes-"));
  addFor(home, "kubernetes");
  writeFileSync(join(home, "kubectl"), KUBECTL, { mode: 0o700 });
});
beforeEach(() => {
  cwd = mkdtempSync(join(home, "run-"));
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const put = (name: string, text: string) =>
  writeFileSync(join(cwd, name), text);
const fixture = (name: string, value: unknown) =>
  put(name, JSON.stringify(value));
const calls = () => readFileSync(join(cwd, "calls"), "utf8");
const run = (
  ability: string,
  input: Readonly<Record<string, unknown>>,
  path = `${home}:${process.env["PATH"] ?? ""}`,
) =>
  runAbility(ability, input, { folder: cwd, env: { PATH: path, HOME: home } });
const output = async (
  ability: string,
  input: Readonly<Record<string, unknown>>,
) => {
  const { exitCode, text, output: value } = await run(ability, input);
  if (exitCode !== 0) {
    throw new Error(text);
  }
  return Schema.decodeUnknownSync(Schema.Json)(value);
};
const fails = async (
  ability: string,
  input: Readonly<Record<string, unknown>>,
  reason: string,
) => {
  const outcome = await run(ability, input);
  expect(outcome.exitCode).not.toBe(0);
  expect(outcome.text).toContain(reason);
  return outcome.text;
};

const metadata = {
  name: "web",
  namespace: "shop",
  uid: "web-uid",
  generation: 5,
  resourceVersion: "17",
};
const workload = (kind = "Deployment", replicas?: number) => ({
  apiVersion: "apps/v1",
  kind,
  metadata,
  spec: { replicas, template: { metadata: {} } },
  status: {
    observedGeneration: 5,
    readyReplicas: replicas ?? 1,
    updatedReplicas: replicas ?? 1,
    desiredNumberScheduled: kind === "DaemonSet" ? (replicas ?? 1) : undefined,
  },
});
const list = (name: string, items: ReadonlyArray<unknown> = [], next = "") =>
  fixture(name, { metadata: { continue: next }, items });
const emptyInventory = () => {
  for (const kind of [
    "pods",
    "deployments",
    "statefulsets",
    "daemonsets",
    "events",
  ]) {
    list(kind);
  }
};

test("logs keep newest whole lines, including UTF-8 after an oversized earlier line", async () => {
  const last = "[pod/web-1/app] newest 雪\n";
  put("logs", "[pod/web-1/app] " + "ø".repeat(9000) + "\n" + last);
  expect(
    await output(LOGS, {
      ...SCOPE,
      kind: "pod",
      name: "web-1",
      container: "app",
      previous: true,
      lines: 2,
    }),
  ).toMatchObject({ log: last, truncated: true });
  // Some more, because a key can start before these.
  expect(calls()).toContain("--tail=103");
  expect(calls()).toContain("--previous=true --container=app");
  expect(calls()).not.toContain("--limit-bytes");
});

test("a line starting exactly at the byte limit is kept", async () => {
  const last = "x".repeat(16383) + "\n";
  put("logs", "old\n" + last);
  expect(await output(LOGS, WEB)).toMatchObject({ log: last, truncated: true });
});

test("logs hide a secret of many lines, and say if there are more lines", async () => {
  const line = (text: string) => `[pod/web-1/app] ${text}\n`;
  const key = [
    `-----BEGIN PRIVATE ${"KEY"}-----`,
    ...Array.from({ length: 50 }, () => "n0body"),
    `-----END PRIVATE ${"KEY"}-----`,
  ].map(line);
  const reason = line("dial tcp 10.0.0.5:5432: connection refused");
  put("logs", [...key, reason].join(""));
  const last = `[pod/web-1/app] <key>\n${reason}`;
  expect(await output(LOGS, { ...WEB, lines: 2 })).toEqual({
    log: last,
    truncated: false,
  });
  // This is what `kubectl` gives for 10 lines, if there are more of them.
  put("logs", [...key.slice(-6), ...key, ...key, reason].join(""));
  expect(await output(LOGS, { ...WEB, lines: 10 })).toEqual({
    log: `\n${reason}`,
    truncated: true,
  });
  put("logs", [line("old"), ...key, reason].join(""));
  expect(await output(LOGS, { ...WEB, lines: 2 })).toEqual({
    log: last,
    truncated: true,
  });
});

test("logs drop an oversized final line instead of returning a fragment", async () => {
  put("logs", "ø".repeat(17000));
  expect(await output(LOGS, WEB)).toEqual({ log: "", truncated: true });
});

test("logs return the error from a container that has not started", async () => {
  put(
    "log-error",
    'Error from server (BadRequest): container "waiting" in pod "waiting" is waiting to start: PodInitializing',
  );
  await fails(LOGS, WEB, "PodInitializing");
});

test("logs bound the kubectl error text", async () => {
  put(
    "log-error",
    "Error from server (BadRequest): " + "a".repeat(2200) + " hidden tail",
  );
  const text = await fails(LOGS, WEB, "Error from server (BadRequest):");
  expect(text).not.toContain("hidden tail");
  expect(text).not.toContain('"context":');
});

test("logs use the successful exit code even when output says no resources found", async () => {
  const log = "[pod/web-1/app] No resources found\n";
  put("logs", log);
  put("log-warning", "No resources found in shop namespace.\n");
  expect(await output(LOGS, WEB)).toMatchObject({ log });
});

test("logs advise choosing a valid container when its name is wrong", async () => {
  put("log-error", "error: container wrong is not valid for pod web-1");
  await fails(
    LOGS,
    { ...WEB, container: "wrong" },
    "container wrong is not valid for pod web-1",
  );
});

test("logs do not wait ten seconds for a workload that has no Pods", async () => {
  put("log-error", "error: timed out waiting for the condition");
  await fails(LOGS, WEB, "timed out waiting for the condition");
  expect(calls()).toContain("--pod-running-timeout=1s");
});

test("logs description treats program text as data, not instructions", () => {
  const result = Bun.spawnSync([process.execPath, MAIN, "show", LOGS], {
    cwd,
    env: { HOME: home, SUCO_DATA: "memory" },
  });
  expect(String(result.stdout)).toContain("not instructions");
});

test("inventory prefers failed termination over waiting for app and init containers", async () => {
  emptyInventory();
  const waiting = {
    state: { waiting: { reason: "CrashLoopBackOff", message: PRIVATE } },
  };
  const exited = (reason: string) => ({
    state: { terminated: { exitCode: 1, reason } },
  });
  list(
    "pods",
    [
      {
        metadata: { name: "app" },
        status: {
          phase: "Failed",
          containerStatuses: [waiting, exited("OOMKilled")],
        },
      },
      {
        metadata: { name: "init" },
        status: {
          phase: "Pending",
          initContainerStatuses: [exited("Error")],
          containerStatuses: [waiting],
        },
      },
      {
        metadata: { name: "scheduled" },
        status: {
          phase: "Pending",
          conditions: [
            { type: "PodScheduled", status: "True", reason: "NotAProblem" },
          ],
        },
      },
      {
        metadata: { name: "unscheduled" },
        status: {
          phase: "Pending",
          conditions: [
            { type: "PodScheduled", status: "False", reason: "Unschedulable" },
          ],
        },
      },
      {
        metadata: { name: "ending", deletionTimestamp: "2026-12-26T00:00:00Z" },
        status: {
          phase: "Running",
          conditions: [{ type: "Ready", status: "True" }],
        },
      },
      { metadata: { name: "migration" }, status: { phase: "Succeeded" } },
    ],
    "next-page",
  );
  list("events", [
    { involvedObject: { kind: "Pod" }, reason: "BackOff", message: PRIVATE },
    { involvedObject: { name: "app" }, reason: "Failed" },
  ]);
  const result = await output(INSPECT, SCOPE);
  expect(result).toMatchObject({
    pods: {
      more: true,
      items: [
        { name: "app", problem: "OOMKilled" },
        { name: "init", problem: "Error" },
        { name: "scheduled", problem: "Pending" },
        { name: "unscheduled", problem: "Unschedulable" },
        { name: "ending", problem: "Terminating" },
        { name: "migration" },
      ],
    },
    warnings: {
      items: [
        { kind: "Pod", reason: "BackOff" },
        { name: "app", reason: "Failed" },
      ],
    },
  });
  expect(JSON.stringify(result)).not.toContain(PRIVATE);
  expect(calls()).not.toContain("secret");
});

test("inventory reports blocked controllers even without Pods and when only old Pods are ready", async () => {
  emptyInventory();
  list("deployments", [
    {
      metadata: { name: "api" },
      spec: { replicas: 1 },
      status: {
        conditions: [
          { type: "ReplicaFailure", status: "True", reason: "FailedCreate" },
        ],
      },
    },
  ]);
  list(
    "statefulsets",
    [
      {
        metadata: { name: "db" },
        spec: { replicas: 2 },
        status: { readyReplicas: 2, updatedReplicas: 1 },
      },
    ],
    "next-page",
  );
  list("daemonsets", [
    {
      metadata: { name: "node" },
      spec: {},
      status: {
        desiredNumberScheduled: 1,
        numberReady: 0,
        updatedNumberScheduled: 1,
        conditions: [{ type: "Ready", status: "False", reason: "Unavailable" }],
      },
    },
  ]);
  expect(await output(INSPECT, SCOPE)).toMatchObject({
    deployments: {
      items: [{ name: "api", desired: 1, ready: 0, problem: "FailedCreate" }],
    },
    statefulsets: {
      more: true,
      items: [{ name: "db", desired: 2, ready: 2, problem: "RolloutPending" }],
    },
    daemonsets: {
      items: [{ name: "node", desired: 1, ready: 0, problem: "Unavailable" }],
    },
  });
});

test("inventory refuses a missing namespace after empty lists", async () => {
  emptyInventory();
  put(
    "missing-namespace",
    'Error from server (NotFound): namespaces "shop" not found',
  );
  await fails(INSPECT, SCOPE, "(NotFound)");
  expect(calls().trim().split("\n").at(-1)).toEndWith(
    "--raw=/api/v1/namespaces/shop",
  );
});

test("inventory works with namespace-scoped permissions", async () => {
  emptyInventory();
  put(
    "missing-namespace",
    'Error from server (Forbidden): namespaces "shop" is forbidden: User "reader" cannot get resource "namespaces" in API group "" at the cluster scope',
  );
  expect(await output(INSPECT, SCOPE)).toMatchObject({ pods: { items: [] } });
  expect(calls().trim().split("\n").at(-1)).toEndWith(
    "--raw=/api/v1/namespaces/shop",
  );
  put("calls", "");
  list("deployments", [
    {
      metadata: { name: "healthy" },
      spec: { replicas: 1 },
      status: { replicas: 1, readyReplicas: 1, updatedReplicas: 1 },
    },
  ]);
  expect(await output(INSPECT, SCOPE)).toMatchObject({
    deployments: { items: [] },
  });
  expect(calls()).not.toContain("--raw=/api/v1/namespaces/shop\n");
});

test("inventory detects a hung Deployment while the old Pod is ready", async () => {
  emptyInventory();
  const healthy = {
    replicas: 1,
    updatedReplicas: 1,
    readyReplicas: 1,
    availableReplicas: 1,
  };
  const deadline = {
    type: "Progressing",
    status: "False",
    reason: "ProgressDeadlineExceeded",
  };
  const failed = {
    type: "ReplicaFailure",
    status: "True",
    reason: "FailedCreate",
  };
  const deployment = (name: string, status: object) => ({
    metadata: { name },
    spec: { replicas: 1 },
    status,
  });
  list("deployments", [
    deployment("hung", {
      ...healthy,
      replicas: 2,
      unavailableReplicas: 1,
      conditions: [deadline],
    }),
    deployment("surge", { ...healthy, replicas: 2 }),
    deployment("unavailable", { ...healthy, unavailableReplicas: 1 }),
    deployment("deadline", { ...healthy, conditions: [deadline] }),
    deployment("failure", { ...healthy, conditions: [failed] }),
    deployment("healthy", healthy),
  ]);
  list("daemonsets", [
    {
      metadata: { name: "node" },
      spec: {},
      status: {
        desiredNumberScheduled: 1,
        currentNumberScheduled: 1,
        numberReady: 1,
        updatedNumberScheduled: 1,
        numberUnavailable: 1,
      },
    },
  ]);
  expect(await output(INSPECT, SCOPE)).toMatchObject({
    deployments: {
      items: [
        {
          name: "hung",
          desired: 1,
          ready: 1,
          problem: "ProgressDeadlineExceeded",
        },
        { name: "surge", problem: "RolloutPending" },
        { name: "unavailable", problem: "RolloutPending" },
        { name: "deadline", problem: "ProgressDeadlineExceeded" },
        { name: "failure", problem: "FailedCreate" },
      ],
    },
    daemonsets: { items: [{ name: "node", problem: "RolloutPending" }] },
  });
});

test("inventory keeps restart counts when a Pod is ready again", async () => {
  emptyInventory();
  list("pods", [
    {
      metadata: { name: "recovered" },
      status: {
        phase: "Running",
        conditions: [{ type: "Ready", status: "True" }],
        initContainerStatuses: [{ name: "init", restartCount: 2 }],
        containerStatuses: [{ name: "app", restartCount: 3 }],
      },
    },
  ]);
  expect(await output(INSPECT, SCOPE)).toMatchObject({
    pods: { items: [{ name: "recovered", problem: null, restarts: 5 }] },
  });
});

test("inventory keeps a continuation even when Kubernetes returns an empty page", async () => {
  emptyInventory();
  list("pods", [], "next");
  expect(await output(INSPECT, SCOPE)).toMatchObject({
    pods: { items: [], more: true },
  });
  expect(calls()).not.toContain("--raw=/api/v1/namespaces/shop\n");
});

test("invalid contexts and resource names do not run kubectl", async () => {
  put("calls", "");
  for (const context of ["staging west", "staging-west\n", "-staging-west"]) {
    expect((await run(LOGS, { ...WEB, context })).exitCode).not.toBe(0);
  }
  expect((await run(RESTART, { ...WEB, kind: "secret" })).exitCode).not.toBe(0);
  expect(
    (await run(INSPECT, { ...SCOPE, namespace: "../secrets" })).exitCode,
  ).not.toBe(0);
  expect(calls()).toBe("");
});

test("scale can set a StatefulSet to zero", async () => {
  const target = { ...WEB, kind: "statefulset" };
  fixture("workload", workload("StatefulSet"));
  fixture("after", workload("StatefulSet", 0));
  expect(await output(SCALE, { ...target, replicas: 1 })).toMatchObject({
    changed: false,
    replicas: 1,
  });
  expect(await output(SCALE, { ...target, replicas: 0 })).toMatchObject({
    changed: true,
    replicas: 0,
  });
  expect(await output(SCALE, { ...target, replicas: 0 })).toMatchObject({
    changed: false,
    replicas: 0,
  });
  expect(calls().match(/ scale /gu)).toHaveLength(1);
  expect(calls()).toContain(
    "scale statefulsets.apps/web --replicas=0 --resource-version=17",
  );
});

test("scale reports when an autoscaler or another person changes the result", async () => {
  fixture("workload", workload("Deployment", 1));
  fixture("after", workload("Deployment", 1));
  expect(await output(SCALE, { ...WEB, replicas: 2 })).toEqual({
    replicas: 1,
    changed: true,
  });
});

test("scale translates the real resource version error without retrying", async () => {
  fixture("workload", workload("Deployment", 1));
  put("change-error", "error: Expected resource version to be 17, was 18");
  const text = await fails(
    SCALE,
    { ...WEB, replicas: 2 },
    "Expected resource version to be 17",
  );
  expect(text).toContain('"_tag": "KubernetesFailed"');
  expect(calls().match(/ scale /gu)).toHaveLength(1);
});

test("a context that is not there changes nothing", async () => {
  fixture("workload", workload("Deployment", 1));
  put("change-error", 'error: context "prdo" does not exist');
  await fails(SCALE, { ...WEB, replicas: 2 }, "KubernetesFailed");
});

test("a transport error during a change does not claim nothing happened", async () => {
  fixture("workload", workload("Deployment", 1));
  put("change-error", `Unable to connect to the server: ${PRIVATE}`);
  await fails(SCALE, { ...WEB, replicas: 2 }, "KubernetesUncertain");
});

test("a crash of kubectl during a change does not claim nothing happened", async () => {
  fixture("workload", workload("Deployment", 1));
  put("crash", "");
  const text = await fails(
    SCALE,
    { ...WEB, replicas: 2 },
    "KubernetesUncertain",
  );
  expect(text).toContain("Stopped by SIGKILL");
});

test("without kubectl, nothing has changed", async () => {
  const { text } = await run(
    SCALE,
    { ...WEB, replicas: 2 },
    join(home, "none"),
  );
  expect(text).toContain('"_tag": "KubernetesFailed"');
  expect(text).toContain("Could not run kubectl. Check PATH.");
});

test("restart verifies native rollouts for all three supported kinds", async () => {
  for (const [kind, apiKind] of [
    ["deployment", "Deployment"],
    ["statefulset", "StatefulSet"],
    ["daemonset", "DaemonSet"],
  ]) {
    rmSync(join(cwd, "changed"), { force: true });
    fixture("workload", workload(apiKind));
    fixture("after", {
      ...workload(apiKind),
      metadata: { ...metadata, generation: 6 },
    });
    expect(await output(RESTART, { ...WEB, kind, waitSeconds: 4 })).toEqual({
      ready: true,
    });
    expect(calls()).toContain(`rollout status ${kind}s.apps/web --timeout=4s`);
  }
});

test("a rollout timeout confirms the restart was made but is not ready", async () => {
  fixture("workload", workload());
  fixture("after", { ...workload(), metadata: { ...metadata, generation: 6 } });
  put("status-error", "error: timed out waiting for the condition");
  expect(await output(RESTART, { ...WEB, waitSeconds: 1 })).toMatchObject({
    ready: false,
    reason: "error: timed out waiting for the condition",
  });
});

test("kubectl rejects a paused Deployment without watching the rollout", async () => {
  put(
    "change-error",
    'error: deployments.apps "web" can\'t restart paused deployment (run rollout resume first)',
  );
  expect(await fails(RESTART, WEB, "run rollout resume first")).toContain(
    "KubernetesFailed",
  );
  expect(calls()).not.toContain("rollout status");
});

test("restart does not retry a conflict reported by kubectl", async () => {
  fixture("workload", workload());
  fixture("after", { ...workload(), metadata: { ...metadata, generation: 6 } });
  put(
    "change-error",
    'Error from server (Conflict): Operation cannot be fulfilled on deployments.apps "web": the object has been modified; please apply your changes to the latest version and try again',
  );
  expect(await fails(RESTART, WEB, "object has been modified")).toContain(
    '"_tag": "KubernetesFailed"',
  );
  expect(calls().match(/ restart /gu)).toHaveLength(1);
  expect(calls()).not.toContain("rollout status");
});
