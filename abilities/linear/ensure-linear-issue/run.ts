import { Effect } from "effect";
import { CreateLinearIssue } from "../create-linear-issue/contract.ts";
import { FindLinearIssues } from "../find-linear-issues/contract.ts";
import { EnsureLinearIssue } from "./contract.ts";

// greybeard: two calls at the same moment can both create the issue, because
// Linear cannot create one on a condition. A lock would only help on one machine.
export const EnsureLinearIssueImplementation = EnsureLinearIssue.implement(
  Effect.gen(function* () {
    const findIssues = yield* FindLinearIssues;
    const createIssue = yield* CreateLinearIssue;

    return Effect.fn(function* (input) {
      const { team, title } = input;
      const { issues } = yield* findIssues({ team, title, openOnly: true });
      const [open] = issues;
      return open === undefined
        ? { issue: yield* createIssue(input), created: true }
        : { issue: open, created: false };
    });
  }),
);
