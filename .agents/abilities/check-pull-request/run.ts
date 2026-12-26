import { Effect, Schema } from "effect";
import { CommandFailed, makeRun } from "suco/commands";
import { CheckPullRequest } from "./contract.ts";
import { FIELDS, PullRequest, stateOf } from "./state.ts";

const decode = Schema.decodeEffect(Schema.fromJsonString(PullRequest));

export const CheckPullRequestImplementation = CheckPullRequest.implement(
  Effect.map(makeRun, (run) =>
    Effect.fn(function* ({ number }) {
      const view = ["pr", "view", String(number), "--json", FIELDS];
      const found = yield* run("gh", ...view).pipe(
        Effect.flatMap(decode),
        Effect.catchTag("SchemaError", ({ message }) =>
          CommandFailed.make({ command: "gh pr view", reason: message }),
        ),
      );
      return stateOf(found);
    }),
  ),
);
