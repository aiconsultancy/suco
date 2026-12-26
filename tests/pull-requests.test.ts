import { expect, test } from "bun:test";
import { Effect, Layer, PlatformError } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { RunLog } from "suco/runs";
import { CheckPullRequest } from "../.agents/abilities/check-pull-request/contract.ts";
import {
  type PullRequest,
  stateOf,
} from "../.agents/abilities/check-pull-request/state.ts";
import { MergePullRequest } from "../.agents/abilities/merge-pull-request/contract.ts";
import { MergePullRequestImplementation } from "../.agents/abilities/merge-pull-request/run.ts";

type Pull = typeof PullRequest.Type;
const HEAD = "a".repeat(40);
const DOCS = "N/A (documentation only)";
const review = (head: string, reviewer: string) => `
- Reviewed head (full SHA): ${head}
- Independent reviewer or session, and model: ${reviewer}
- Findings and resolution: none
`;
const check = (name: string, conclusion: string, startedAt = "1") => ({
  name,
  workflowName: name === "PR title" ? name : "Checks",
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
  baseRefName: "main",
  files: [{ path: "a.ts" }],
  changedFiles: 1,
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
    { body: review(DOCS, ""), files: [{ path: "README.md" }] },
    0,
    undefined,
  ],
  [
    "says so, but changes code",
    { body: review(DOCS, "") },
    0,
    "more than documentation",
  ],
  [
    "says so in a comment",
    { body: `<!-- ${DOCS} -->${review("pending", "")}` },
    0,
    "A review of",
  ],
  ["has a longer commit", { body: review(`${HEAD}b`, "A") }, 0, "A review of"],
  ["has a base that is not main", { baseRefName: "feat/b" }, 0, "feat/b"],
  [
    "has a green check of another workflow with the same name",
    {
      statusCheckRollup: [
        title,
        check("Quality checks", "FAILURE"),
        { ...check("Quality checks", "SUCCESS", "2"), workflowName: "Other" },
      ],
    },
    0,
    "FAILURE",
  ],
  [
    "is a release",
    { headRefName: "release-please--branches--main" },
    0,
    "maintainer",
  ],
  ...[
    "AGENTS.md",
    "packages/core/AGENTS.md",
    "skills/suco/SKILL.md",
    ".agents/skills/a/SKILL.md",
    ".github/workflows/check.yml",
    "scripts/hooks/a.sh",
    "mise.toml",
    "release-please-config.json",
    ".agents/abilities/check-pull-request/state.ts",
  ].map((path): [string, Partial<Pull>, number, string] => [
    `changes ${path}`,
    { files: [{ path: "a.ts" }, { path }], changedFiles: 2 },
    0,
    path,
  ]),
  [
    "has more files than GitHub lists",
    { changedFiles: 101 },
    0,
    "all its files",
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

test.each([
  [false, { _tag: "NotReadyToMerge", missing: ["a review"] }],
  // It merges only the commit that it checked.
  [
    true,
    {
      _tag: "CommandFailed",
      command: `gh pr merge 1 --squash --match-head-commit ${HEAD} --subject fix: a (#1) --body text`,
    },
  ],
])(
  "merge-pull-request, if the pull request is ready: %s",
  (ready, expected) => {
    const checked = CheckPullRequest.implement(
      Effect.succeed(() =>
        Effect.succeed({
          title: "fix: a",
          head: HEAD,
          ready,
          waiting: [],
          missing: ready ? [] : ["a review"],
        }),
      ),
    );
    // No command starts, so the first one is in the error.
    const spawner = ChildProcessSpawner.make(() =>
      Effect.fail(
        // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the Effect version is pinned
        PlatformError.systemError({
          _tag: "NotFound",
          module: "ChildProcess",
          method: "spawn",
        }),
      ),
    );
    return Effect.runPromise(
      Effect.gen(function* () {
        const merge = yield* MergePullRequest;
        expect(
          yield* Effect.flip(merge({ number: 1, summary: "text" })),
        ).toMatchObject(expected);
      }).pipe(
        Effect.provide(
          MergePullRequestImplementation.layer.pipe(
            Layer.provide([
              checked.layer.pipe(Layer.provide(RunLog.layerNoop)),
              Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
              RunLog.layerNoop,
            ]),
          ),
        ),
      ),
    );
  },
);
