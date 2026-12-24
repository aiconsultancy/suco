import { Effect, Schema } from "effect";
import { signed, Subspace } from "../../clients/subspace/index.ts";
import { PostSubspaceProjectUpdate } from "./contract.ts";

const Posted = Schema.Struct({
  update: Schema.Struct({ id: Schema.String, createdAt: Schema.String }),
});

export const PostSubspaceProjectUpdateLive = PostSubspaceProjectUpdate.live(
  Effect.gen(function* () {
    const subspace = yield* Subspace;

    return Effect.fn(function* ({ project, health, body, agent }, { secrets }) {
      const account = subspace.as(secrets.SUBSPACE_TOKEN);
      const { update } = yield* account.send(
        "POST",
        `/projects/${encodeURIComponent(project)}/updates`,
        { health, body: signed(yield* account.me, body, agent) },
        Posted,
      );
      return update;
    });
  }),
);
