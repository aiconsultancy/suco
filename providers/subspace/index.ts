import { Provider } from "suco";
import { Subspace } from "./client/index.ts";
import { CommentOnSubspaceIssueLive } from "./src/comment-on-subspace-issue/live.ts";
import { CreateSubspaceIssueLive } from "./src/create-subspace-issue/live.ts";
import { EnsureSubspaceIssueLive } from "./src/ensure-subspace-issue/live.ts";
import { FindSubspaceDecisionsLive } from "./src/find-subspace-decisions/live.ts";
import { FindSubspaceIssuesLive } from "./src/find-subspace-issues/live.ts";
import { FindSubspaceProjectsLive } from "./src/find-subspace-projects/live.ts";
import { PostSubspaceProjectUpdateLive } from "./src/post-subspace-project-update/live.ts";
import { ProposeSubspaceDecisionLive } from "./src/propose-subspace-decision/live.ts";
import { ReadSubspaceDecisionLive } from "./src/read-subspace-decision/live.ts";
import { ReadSubspaceIssueLive } from "./src/read-subspace-issue/live.ts";
import { UpdateSubspaceIssueLive } from "./src/update-subspace-issue/live.ts";

export * from "./client/index.ts";
export * from "./src/comment-on-subspace-issue/contract.ts";
export * from "./src/create-subspace-issue/contract.ts";
export * from "./src/ensure-subspace-issue/contract.ts";
export * from "./src/find-subspace-decisions/contract.ts";
export * from "./src/find-subspace-issues/contract.ts";
export * from "./src/find-subspace-projects/contract.ts";
export * from "./src/post-subspace-project-update/contract.ts";
export * from "./src/propose-subspace-decision/contract.ts";
export * from "./src/read-subspace-decision/contract.ts";
export * from "./src/read-subspace-issue/contract.ts";
export * from "./src/update-subspace-issue/contract.ts";
export {
  CommentOnSubspaceIssueLive,
  CreateSubspaceIssueLive,
  EnsureSubspaceIssueLive,
  FindSubspaceDecisionsLive,
  FindSubspaceIssuesLive,
  FindSubspaceProjectsLive,
  PostSubspaceProjectUpdateLive,
  ProposeSubspaceDecisionLive,
  ReadSubspaceDecisionLive,
  ReadSubspaceIssueLive,
  UpdateSubspaceIssueLive,
};

/** Abilities for the issues, projects and decisions of Subspace, and their client. */
export const provider = Provider("subspace", {
  abilities: [
    FindSubspaceIssuesLive,
    ReadSubspaceIssueLive,
    CreateSubspaceIssueLive,
    EnsureSubspaceIssueLive,
    UpdateSubspaceIssueLive,
    CommentOnSubspaceIssueLive,
    FindSubspaceProjectsLive,
    PostSubspaceProjectUpdateLive,
    FindSubspaceDecisionsLive,
    ReadSubspaceDecisionLive,
    ProposeSubspaceDecisionLive,
  ],
  clients: Subspace.layer,
});
