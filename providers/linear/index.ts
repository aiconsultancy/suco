import { Provider } from "suco";
import { Linear } from "./client/index.ts";
import { CreateLinearIssueLive } from "./src/create-linear-issue/live.ts";
import { EnsureLinearIssueLive } from "./src/ensure-linear-issue/live.ts";
import { FindLinearIssuesLive } from "./src/find-linear-issues/live.ts";

export {
  Linear,
  LINEAR_ISSUE_FIELDS,
  LINEAR_SECRETS,
  LinearAccessDenied,
  LinearIssue,
  LinearRequestFailed,
  LinearTeamNotFound,
} from "./client/index.ts";
export * from "./src/create-linear-issue/contract.ts";
export * from "./src/ensure-linear-issue/contract.ts";
export * from "./src/find-linear-issues/contract.ts";
export { CreateLinearIssueLive, EnsureLinearIssueLive, FindLinearIssuesLive };

/** Abilities for the issues of Linear, and their client. */
export const provider = Provider("linear", {
  abilities: [
    CreateLinearIssueLive,
    EnsureLinearIssueLive,
    FindLinearIssuesLive,
  ],
  clients: Linear.layer,
});
