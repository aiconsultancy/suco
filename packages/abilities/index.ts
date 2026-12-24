import { Layer } from "effect";
import { Linear } from "./clients/linear/index.ts";
import { Subspace } from "./clients/subspace/index.ts";
import { CheckHostsLive } from "./src/check-hosts/live.ts";
import { CommentOnSubspaceIssueLive } from "./src/comment-on-subspace-issue/live.ts";
import { CreateAbilityLive } from "./src/create-ability/live.ts";
import { CreateLinearIssueLive } from "./src/create-linear-issue/live.ts";
import { CreateSubspaceIssueLive } from "./src/create-subspace-issue/live.ts";
import { EnsureLinearIssueLive } from "./src/ensure-linear-issue/live.ts";
import { EnsureSubspaceIssueLive } from "./src/ensure-subspace-issue/live.ts";
import { FindLinearIssuesLive } from "./src/find-linear-issues/live.ts";
import { FindRepeatedWorkLive } from "./src/find-repeated-work/live.ts";
import { FindSharedAbilitiesLive } from "./src/find-shared-abilities/live.ts";
import { FindSubspaceDecisionsLive } from "./src/find-subspace-decisions/live.ts";
import { FindSubspaceIssuesLive } from "./src/find-subspace-issues/live.ts";
import { FindSubspaceProjectsLive } from "./src/find-subspace-projects/live.ts";
import { InspectRunsLive } from "./src/inspect-runs/live.ts";
import { PingHostLive } from "./src/ping-host/live.ts";
import { PostSubspaceProjectUpdateLive } from "./src/post-subspace-project-update/live.ts";
import { ProposeSubspaceDecisionLive } from "./src/propose-subspace-decision/live.ts";
import { ReadResultsLive } from "./src/read-results/live.ts";
import { ReadSubspaceDecisionLive } from "./src/read-subspace-decision/live.ts";
import { ReadSubspaceIssueLive } from "./src/read-subspace-issue/live.ts";
import { UpdateSubspaceIssueLive } from "./src/update-subspace-issue/live.ts";
import { ValidateConfigLive } from "./src/validate-config/live.ts";
import { WatchHostsLive } from "./src/watch-hosts/live.ts";
import { WriteFileLive } from "./src/write-file/live.ts";

/** Every ability that comes with Suco. The catalogue works out the order. */
export const builtInAbilities = [
  WriteFileLive,
  PingHostLive,
  ValidateConfigLive,
  CheckHostsLive,
  WatchHostsLive,
  CreateAbilityLive,
  FindRepeatedWorkLive,
  FindSharedAbilitiesLive,
  InspectRunsLive,
  ReadResultsLive,
  FindLinearIssuesLive,
  CreateLinearIssueLive,
  EnsureLinearIssueLive,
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
];

/** The contract of each one, by the name that other abilities import. */
export const builtInContracts = {
  "suco/abilities/check-hosts": () => import("./src/check-hosts/contract.ts"),
  "suco/abilities/comment-on-subspace-issue": () =>
    import("./src/comment-on-subspace-issue/contract.ts"),
  "suco/abilities/create-ability": () =>
    import("./src/create-ability/contract.ts"),
  "suco/abilities/create-linear-issue": () =>
    import("./src/create-linear-issue/contract.ts"),
  "suco/abilities/create-subspace-issue": () =>
    import("./src/create-subspace-issue/contract.ts"),
  "suco/abilities/ensure-linear-issue": () =>
    import("./src/ensure-linear-issue/contract.ts"),
  "suco/abilities/ensure-subspace-issue": () =>
    import("./src/ensure-subspace-issue/contract.ts"),
  "suco/abilities/find-linear-issues": () =>
    import("./src/find-linear-issues/contract.ts"),
  "suco/abilities/find-repeated-work": () =>
    import("./src/find-repeated-work/contract.ts"),
  "suco/abilities/find-shared-abilities": () =>
    import("./src/find-shared-abilities/contract.ts"),
  "suco/abilities/find-subspace-decisions": () =>
    import("./src/find-subspace-decisions/contract.ts"),
  "suco/abilities/find-subspace-issues": () =>
    import("./src/find-subspace-issues/contract.ts"),
  "suco/abilities/find-subspace-projects": () =>
    import("./src/find-subspace-projects/contract.ts"),
  "suco/abilities/inspect-runs": () => import("./src/inspect-runs/contract.ts"),
  "suco/abilities/ping-host": () => import("./src/ping-host/contract.ts"),
  "suco/abilities/post-subspace-project-update": () =>
    import("./src/post-subspace-project-update/contract.ts"),
  "suco/abilities/propose-subspace-decision": () =>
    import("./src/propose-subspace-decision/contract.ts"),
  "suco/abilities/read-results": () => import("./src/read-results/contract.ts"),
  "suco/abilities/read-subspace-decision": () =>
    import("./src/read-subspace-decision/contract.ts"),
  "suco/abilities/read-subspace-issue": () =>
    import("./src/read-subspace-issue/contract.ts"),
  "suco/abilities/update-subspace-issue": () =>
    import("./src/update-subspace-issue/contract.ts"),
  "suco/abilities/validate-config": () =>
    import("./src/validate-config/contract.ts"),
  "suco/abilities/watch-hosts": () => import("./src/watch-hosts/contract.ts"),
  "suco/abilities/write-file": () => import("./src/write-file/contract.ts"),
};

/** The clients that these abilities share. */
export type BuiltInClients = Linear | Subspace;
export const builtInClients = Layer.mergeAll(Linear.layer, Subspace.layer);
