import { Effect, Schedule } from "effect";
import { SecureRandom } from "effect/crypto";
import {
  signed,
  Subspace,
  SubspaceIssue,
} from "../../clients/subspace/index.ts";
import { CreateSubspaceIssue } from "./contract.ts";

export const CreateSubspaceIssueLive = CreateSubspaceIssue.live(
  Effect.gen(function* () {
    const subspace = yield* Subspace;
    const random = yield* SecureRandom.SecureRandom;

    return Effect.fn(function* (
      { project, description, parent, agent, ...issue },
      { secrets },
    ) {
      const account = subspace.as(secrets.SUBSPACE_TOKEN);
      const body = {
        ...issue,
        projectId: yield* account.projectId(project),
        // An issue without a description must also say who wrote it.
        description: signed(
          yield* account.me,
          description ?? issue.summary,
          agent,
        ),
        ...(parent === undefined ? {} : { parentId: parent }),
        // Subspace creates one issue for this key, so a second try is safe.
        idempotencyKey: yield* random.uuidV4(),
      };
      return yield* account
        .send("POST", "/issues/idempotent", body, SubspaceIssue)
        .pipe(
          Effect.retry({
            times: 2,
            schedule: Schedule.exponential("300 millis"),
            while: ({ _tag }) => _tag === "SubspaceUnavailable",
          }),
        );
    });
  }),
);
