import { Effect } from "effect";
import {
  pageOf,
  Subspace,
  SubspaceProject,
} from "../../clients/subspace/index.ts";
import { FindSubspaceProjects } from "./contract.ts";

const Page = pageOf(SubspaceProject);

export const FindSubspaceProjectsLive = FindSubspaceProjects.live(
  Effect.gen(function* () {
    const subspace = yield* Subspace;

    return ({ query, status, after }, { secrets }) =>
      subspace
        .as(secrets.SUBSPACE_TOKEN)
        .get("/projects", Page, { q: query, status, cursor: after })
        .pipe(
          Effect.map(({ items, nextCursor }) => ({
            projects: items,
            next: nextCursor,
          })),
        );
  }),
);
