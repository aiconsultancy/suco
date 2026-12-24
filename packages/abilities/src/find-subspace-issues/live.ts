import { Effect } from "effect";
import {
  pageOf,
  Subspace,
  SubspaceIssue,
} from "../../clients/subspace/index.ts";
import { FindSubspaceIssues } from "./contract.ts";

const OPEN = ["triage", "backlog", "unstarted", "started"];

const Page = pageOf(SubspaceIssue);

export const FindSubspaceIssuesLive = FindSubspaceIssues.live(
  Effect.gen(function* () {
    const subspace = yield* Subspace;

    return (
      { project, query, openOnly = false, mine = false, parent, after },
      { secrets },
    ) =>
      subspace
        .as(secrets.SUBSPACE_TOKEN)
        .get("/issues", Page, {
          project,
          q: query,
          stateType: openOnly ? OPEN : undefined,
          assignee: mine ? "me" : undefined,
          parent,
          cursor: after,
        })
        .pipe(
          Effect.map(({ items, nextCursor }) => ({
            issues: items,
            next: nextCursor,
          })),
        );
  }),
);
