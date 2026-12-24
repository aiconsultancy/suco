import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { RunLog } from "suco/runs";
import { CheckPullRequest } from "../.agents/abilities/check-pull-request/contract.ts";
import {
  type PullRequest,
  stateOf,
} from "../.agents/abilities/check-pull-request/state.ts";
import { MergePullRequest } from "../.agents/abilities/merge-pull-request/contract.ts";
import { MergePullRequestLive } from "../.agents/abilities/merge-pull-request/live.ts";

type Pull = typeof PullRequest.Type;
const HEAD = "a".repeat(40);
const review = (head: string, reviewer: string) => `
- Reviewed head (full SHA): ${head}
- Independent reviewer or session, and model: ${reviewer}
- Findings and resolution: none
`;
const check = (name: string, conclusion: string, startedAt = "1") => ({
  name,
  conclusion,
  startedAt,
  status: conclusion === "" ? "IN_PROGRESS" : "COMPLETED",
});
const title = check("PR title", "SUCCESS");
const by = (email: string) => [{ oid: "b1", authors: [{ email }] }];

const good: Pull = {
  title: "fix: a",
  body: review(HEAD, "A"),
  state: "OPEN",
  isDraft: false,
  mergeable: "MERGEABLE",
  headRefOid: HEAD,
  headRefName: "fix/a",
  commits: by("1+a@users.noreply.github.com"),
  statusCheckRollup: [title, check("Quality checks", "SUCCESS")],
};

test.each<
  [string, Partial<Pull>, waiting: number, missing: string | undefined]
>([
  ["is ready", {}, 0, undefined],
  [
    "runs",
    { statusCheckRollup: [title, check("Quality checks", "")] },
    1,
    undefined,
  ],
  ["has no checks", { statusCheckRollup: [] }, 2, undefined],
  [
    "failed",
    { statusCheckRollup: [title, check("Quality checks", "FAILURE")] },
    0,
    "FAILURE",
  ],
  [
    "was red and is green now",
    {
      statusCheckRollup: [
        check("Quality checks", "SUCCESS", "2"),
        title,
        check("Quality checks", "FAILURE"),
      ],
    },
    0,
    undefined,
  ],
  [
    "was reviewed before the last commit",
    { body: review("c".repeat(40), "A") },
    0,
    "A review of",
  ],
  ["has no reviewer yet", { body: review(HEAD, "pending") }, 0, "The reviewer"],
  [
    "changes only documentation",
    { body: "N/A (documentation only)" },
    0,
    undefined,
  ],
  [
    "is a release",
    { headRefName: "release-please--branches--main" },
    0,
    "maintainer",
  ],
  ["shows a private address", { commits: by("a@example.com") }, 0, "Commit b1"],
  ["has conflicts", { mergeable: "CONFLICTING" }, 0, "conflicts"],
  ["is new to GitHub", { mergeable: "UNKNOWN" }, 1, undefined],
  ["is merged", { state: "MERGED" }, 0, "MERGED"],
  ["is a draft", { isDraft: true }, 0, "draft"],
])("a pull request that %s", (_, change, waiting, missing) => {
  const state = stateOf({ ...good, ...change });
  expect(state.waiting).toHaveLength(waiting);
  expect(state.missing).toEqual(
    missing === undefined ? [] : [expect.stringContaining(missing)],
  );
  expect(state.ready).toBe(waiting === 0 && missing === undefined);
});

test("merge-pull-request merges nothing that is not ready", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const merge = yield* MergePullRequest;
      expect(
        yield* Effect.flip(merge({ number: 1, summary: "a" })),
      ).toMatchObject({ _tag: "NotReadyToMerge", missing: ["a review"] });
    }).pipe(
      Effect.provide(
        MergePullRequestLive.layer.pipe(
          Layer.provide(
            CheckPullRequest.live(
              Effect.succeed(() =>
                Effect.succeed({
                  title: "",
                  head: HEAD,
                  ready: false,
                  waiting: [],
                  missing: ["a review"],
                }),
              ),
            ).layer,
          ),
          // It dies if the ability starts a command.
          Layer.provide(
            Layer.mock(ChildProcessSpawner.ChildProcessSpawner, {}),
          ),
          Layer.provide(RunLog.layerNoop),
        ),
      ),
    ),
  ));
