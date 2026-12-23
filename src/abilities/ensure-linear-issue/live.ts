import { Effect } from "effect";
import type { LinearIssue } from "../../linear/index.ts";
import { CreateLinearIssue } from "../create-linear-issue/contract.ts";
import { FindLinearIssues } from "../find-linear-issues/contract.ts";
import { EnsureLinearIssue } from "./contract.ts";

const isOpen = ({ state }: typeof LinearIssue.Type) =>
  !["completed", "canceled", "duplicate"].includes(state.type);

// greybeard: two calls at the same moment can both create the issue, because
// Linear cannot create one on a condition. A lock would only help on one machine.
export const EnsureLinearIssueLive = EnsureLinearIssue.live(
  Effect.gen(function* () {
    const findIssues = yield* FindLinearIssues;
    const createIssue = yield* CreateLinearIssue;

    return Effect.fn(function* (input) {
      const { team, title } = input;
      let page = yield* findIssues({ team, title });
      while (page.next !== null && !page.issues.some(isOpen)) {
        page = yield* findIssues({ team, title, after: page.next });
      }
      const open = page.issues.find(isOpen);
      return open === undefined
        ? { issue: yield* createIssue(input), created: true }
        : { issue: open, created: false };
    });
  }),
);
