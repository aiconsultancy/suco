import { Array, Clock, Duration, Effect, Option, Order, Schema } from "effect";
import { GithubFailed, makeRead } from "../_github/index.ts";
import { WaitForGithubChecks } from "./contract.ts";

/** GitHub needs some seconds to start the checks of a new commit. */
const PATIENCE_SECONDS = 30;

const Run = Schema.Struct({
  __typename: Schema.Literal("CheckRun"),
  name: Schema.String,
  workflowName: Schema.String,
  status: Schema.String,
  conclusion: Schema.String,
  detailsUrl: Schema.String,
  startedAt: Schema.String,
});
/** Of another service. */
const Status = Schema.Struct({
  __typename: Schema.Literal("StatusContext"),
  context: Schema.String,
  state: Schema.String,
  targetUrl: Schema.String,
  startedAt: Schema.String,
});
export const Pull = Schema.Struct({
  headRefOid: Schema.String,
  statusCheckRollup: Schema.Union([Run, Status]).pipe(
    Schema.Array,
    Schema.NullOr,
  ),
});

const PASSED = ["SUCCESS", "SKIPPED", "NEUTRAL"];
const OPEN = ["PENDING", "EXPECTED"];

type One = typeof Run.Type | typeof Status.Type;
const checkOf = (one: One) =>
  one.__typename === "CheckRun"
    ? {
        name: one.workflowName ? `${one.workflowName} / ${one.name}` : one.name,
        shortName: one.name,
        // A run that is not done has no conclusion.
        state: one.conclusion || one.status,
        isOpen: one.conclusion === "",
        url: one.detailsUrl,
      }
    : {
        name: one.context,
        shortName: one.context,
        state: one.state,
        isOpen: OPEN.includes(one.state),
        url: one.targetUrl,
      };

/** The newest first. A run that has not started has the year 1. */
const byStart = Order.flip(
  Order.mapInput(Order.String, ({ startedAt }: One) =>
    startedAt.startsWith("0001") ? "now" : startedAt,
  ),
);

/** What the checks say now. Only the newest of each name counts. */
const summaryOf = (pull: typeof Pull.Type, expected: ReadonlyArray<string>) => {
  const newest = (pull.statusCheckRollup ?? []).toSorted(byStart);
  const all = Array.dedupeWith(
    newest.map((one) => ({ ...checkOf(one), kind: one.__typename })),
    (a, b) => a.kind === b.kind && a.name === b.name,
  );
  const matchesFor = (wanted: string) => {
    const exact = all.filter((one) => one.name === wanted);
    const hit =
      exact.length > 0 ? exact : all.filter((one) => one.shortName === wanted);
    return Array.dedupe(hit.map((one) => one.name));
  };
  const ambiguous = expected.find((wanted) => matchesFor(wanted).length > 1);
  if (ambiguous !== undefined) {
    return Effect.fail(
      GithubFailed.make({
        reason: `Expected check "${ambiguous}" matches more than one check: ${matchesFor(ambiguous).join(", ")}`,
      }),
    );
  }
  const missing = expected
    .filter((wanted) => matchesFor(wanted).length === 0)
    .map((name) => ({ name, state: "WAITING", isOpen: true, url: "" }));
  return Effect.succeed({
    commit: pull.headRefOid,
    checks: [...all, ...missing],
  });
};

type Summary = Effect.Success<ReturnType<typeof summaryOf>>;

/** Without a commit before the first answer. */
type Seen = Omit<Summary, "commit"> & { readonly commit: string | null };

const format = (
  summary: Seen,
  status: "passed" | "failed" | "timed out" | "no checks" | "new commit",
) => ({
  commit: summary.commit,
  status,
  checks: summary.checks
    .filter(({ state }) => state !== "SUCCESS")
    .map(({ name, state, url }) => ({
      name,
      state: state.toLowerCase(),
      ...(url ? { url } : {}),
    })),
});

export const waitForChecks = Effect.fnUntraced(function* <E>(
  read: Effect.Effect<typeof Pull.Type, E>,
  expected: ReadonlyArray<string>,
  timeoutSeconds: number,
  pollSeconds: number,
) {
  const started = yield* Clock.currentTimeMillis;
  const deadline = started + timeoutSeconds * 1000;
  const graceAt = Math.min(deadline, started + PATIENCE_SECONDS * 1000);
  let initial: string | undefined;
  let last: Seen = {
    commit: null,
    checks: expected.map((name) => ({
      name,
      state: "WAITING",
      isOpen: true,
      url: "",
    })),
  };

  while (true) {
    const left = deadline - (yield* Clock.currentTimeMillis);
    if (left <= 0) {
      return format(last, "timed out");
    }
    const maybe = yield* Effect.timeoutOption(read, Duration.millis(left));
    if (Option.isNone(maybe)) {
      return format(last, "timed out");
    }
    // The checks of another commit do not matter any more.
    const commit = maybe.value.headRefOid;
    if (initial !== undefined && commit !== initial) {
      return format({ commit, checks: [] }, "new commit");
    }
    initial = commit;
    const now = yield* summaryOf(maybe.value, expected);
    last = now;

    const hasChecks = now.checks.length > 0;
    const isOpen = now.checks.some((one) => one.isOpen);
    if (hasChecks && !isOpen) {
      const ok = now.checks.every(({ state }) => PASSED.includes(state));
      return format(now, ok ? "passed" : "failed");
    }
    const limit = hasChecks ? deadline : graceAt;
    const waitMs = Math.min(
      pollSeconds * 1000,
      Math.max(0, limit - (yield* Clock.currentTimeMillis)),
    );
    if (waitMs <= 0) {
      return format(now, hasChecks ? "timed out" : "no checks");
    }
    yield* Effect.sleep(Duration.millis(waitMs));
  }
});

export const WaitForGithubChecksImplementation = WaitForGithubChecks.implement(
  Effect.map(
    makeRead,
    (read) =>
      ({
        repository,
        number,
        expected = [],
        timeoutSeconds = 600,
        pollSeconds = 15,
      }) => {
        const view = ["pr", "view", String(number), `--repo=${repository}`];
        return waitForChecks(
          read(
            [...view, "--json=headRefOid,statusCheckRollup"],
            Schema.fromJsonString(Pull),
          ),
          expected,
          timeoutSeconds,
          pollSeconds,
        );
      },
  ),
);
