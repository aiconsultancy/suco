import { Effect } from "effect";
import {
  pageOf,
  Subspace,
  SubspaceDecision,
} from "../../clients/subspace/index.ts";
import { FindSubspaceDecisions } from "./contract.ts";

const Page = pageOf(SubspaceDecision);

export const FindSubspaceDecisionsLive = FindSubspaceDecisions.live(
  Effect.gen(function* () {
    const subspace = yield* Subspace;

    return (
      { project, issue, query, status, mine = false, after },
      { secrets },
    ) =>
      subspace
        .as(secrets.SUBSPACE_TOKEN)
        .get("/decisions", Page, {
          project,
          issue,
          q: query,
          status,
          assignedToMe: mine ? true : undefined,
          cursor: after,
        })
        .pipe(
          Effect.map(({ items, nextCursor }) => ({
            decisions: items,
            next: nextCursor,
          })),
        );
  }),
);
