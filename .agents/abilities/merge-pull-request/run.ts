import { Effect, Schedule } from "effect";
import { makeRun } from "suco/commands";
import { CheckPullRequest } from "../check-pull-request/contract.ts";
import { MergePullRequest, NotReadyToMerge } from "./contract.ts";

const PAUSE = "15 seconds";
const TIMES = 80;

export const MergePullRequestImplementation = MergePullRequest.implement(
  Effect.gen(function* () {
    const checkPullRequest = yield* CheckPullRequest;
    const run = yield* makeRun;

    return Effect.fn(function* ({ number, summary }) {
      const { ready, missing, waiting, title, head } = yield* checkPullRequest({
        number,
      }).pipe(
        Effect.repeat({
          // What somebody must do does not change while this waits.
          while: (state) => state.missing.length === 0 && !state.ready,
          schedule: Schedule.spaced(PAUSE),
          times: TIMES,
        }),
      );
      if (!ready) {
        return yield* NotReadyToMerge.make({
          missing: [...missing, ...waiting],
        });
      }
      const id = String(number);
      const text = ["--subject", `${title} (#${id})`, "--body", summary];
      const only = ["--squash", "--match-head-commit", head];
      yield* run("gh", "pr", "merge", id, ...only, ...text).pipe(
        // An edit of the text starts a check again, and GitHub waits for its report.
        Effect.retry({
          while: ({ reason }) => reason.includes("status check"),
          schedule: Schedule.spaced(PAUSE),
          times: 8,
        }),
      );
      const field = ["--json", "mergeCommit", "--jq", ".mergeCommit.oid"];
      const commit = yield* run("gh", "pr", "view", id, ...field);
      return { commit: commit.trim() };
    });
  }),
);
