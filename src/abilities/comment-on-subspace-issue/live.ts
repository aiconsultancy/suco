import { Effect, Schema } from "effect";
import { Subspace } from "../../subspace/index.ts";
import { CommentOnSubspaceIssue } from "./contract.ts";

const Added = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
});

export const CommentOnSubspaceIssueLive = CommentOnSubspaceIssue.live(
  Effect.gen(function* () {
    const subspace = yield* Subspace;

    return Effect.fn(function* (
      { issue, body, needsAttention = false, agent },
      { secrets },
    ) {
      const account = subspace.as(secrets.SUBSPACE_TOKEN);
      return yield* account.send(
        "POST",
        `/issues/${encodeURIComponent(issue)}/comments`,
        { body: yield* account.signed(body, agent), needsAttention },
        Added,
      );
    });
  }),
);
