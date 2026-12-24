import type * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, FileSystem, Layer, Path } from "effect";
import { Digest, type SecureRandom } from "effect/crypto";
import type { HttpClient } from "effect/http";
import { UserDirectories } from "effect/persistence";
import { CheckHostsLive } from "../abilities/check-hosts/live.ts";
import { CommentOnSubspaceIssueLive } from "../abilities/comment-on-subspace-issue/live.ts";
import { CreateAbilityLive } from "../abilities/create-ability/live.ts";
import { CreateLinearIssueLive } from "../abilities/create-linear-issue/live.ts";
import { CreateSubspaceIssueLive } from "../abilities/create-subspace-issue/live.ts";
import { EnsureLinearIssueLive } from "../abilities/ensure-linear-issue/live.ts";
import { EnsureSubspaceIssueLive } from "../abilities/ensure-subspace-issue/live.ts";
import { FindLinearIssuesLive } from "../abilities/find-linear-issues/live.ts";
import { FindRepeatedWorkLive } from "../abilities/find-repeated-work/live.ts";
import { FindSharedAbilitiesLive } from "../abilities/find-shared-abilities/live.ts";
import { FindSubspaceDecisionsLive } from "../abilities/find-subspace-decisions/live.ts";
import { FindSubspaceIssuesLive } from "../abilities/find-subspace-issues/live.ts";
import { FindSubspaceProjectsLive } from "../abilities/find-subspace-projects/live.ts";
import { InspectRunsLive } from "../abilities/inspect-runs/live.ts";
import { PingHostLive } from "../abilities/ping-host/live.ts";
import { PostSubspaceProjectUpdateLive } from "../abilities/post-subspace-project-update/live.ts";
import { ProposeSubspaceDecisionLive } from "../abilities/propose-subspace-decision/live.ts";
import { ReadResultsLive } from "../abilities/read-results/live.ts";
import { ReadSubspaceDecisionLive } from "../abilities/read-subspace-decision/live.ts";
import { ReadSubspaceIssueLive } from "../abilities/read-subspace-issue/live.ts";
import { UpdateSubspaceIssueLive } from "../abilities/update-subspace-issue/live.ts";
import { ValidateConfigLive } from "../abilities/validate-config/live.ts";
import { WatchHostsLive } from "../abilities/watch-hosts/live.ts";
import { WriteFileLive } from "../abilities/write-file/live.ts";
import { Catalogue } from "../catalogue/index.ts";
import {
  addAbilities,
  foldersIn,
  loadAbilities,
  type Modules,
  type ProjectAbilities,
  shareAbilities,
  trustAbilities,
  trustedFolders,
} from "../library/index.ts";
import type { Linear } from "../linear/index.ts";
import type { RunLog } from "../runs/index.ts";
import { projectOf } from "../state/index.ts";
import type { Subspace } from "../subspace/index.ts";

/** What every ability can use besides other abilities. */
// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
type HostServices =
  | BunServices.BunServices
  | HttpClient.HttpClient
  | RunLog
  | SecureRandom.SecureRandom
  | Linear
  | Subspace;
// oxlint-enable effecttsgo/unstable-api-usage

/** What an ability in a folder can import. */
const modules: Modules = {
  effect: () => import("effect"),
  "effect/encoding": () => import("effect/encoding"),
  "effect/http": () => import("effect/http"),
  "effect/process": () => import("effect/process"),
  suco: () => import("../ability/index.ts"),
  "suco/abilities/check-hosts": () =>
    import("../abilities/check-hosts/contract.ts"),
  "suco/abilities/create-ability": () =>
    import("../abilities/create-ability/contract.ts"),
  "suco/abilities/create-linear-issue": () =>
    import("../abilities/create-linear-issue/contract.ts"),
  "suco/abilities/ensure-linear-issue": () =>
    import("../abilities/ensure-linear-issue/contract.ts"),
  "suco/abilities/find-linear-issues": () =>
    import("../abilities/find-linear-issues/contract.ts"),
  "suco/abilities/find-repeated-work": () =>
    import("../abilities/find-repeated-work/contract.ts"),
  "suco/abilities/find-shared-abilities": () =>
    import("../abilities/find-shared-abilities/contract.ts"),
  "suco/abilities/inspect-runs": () =>
    import("../abilities/inspect-runs/contract.ts"),
  "suco/abilities/ping-host": () =>
    import("../abilities/ping-host/contract.ts"),
  "suco/abilities/read-results": () =>
    import("../abilities/read-results/contract.ts"),
  "suco/abilities/find-subspace-issues": () =>
    import("../abilities/find-subspace-issues/contract.ts"),
  "suco/abilities/read-subspace-issue": () =>
    import("../abilities/read-subspace-issue/contract.ts"),
  "suco/abilities/create-subspace-issue": () =>
    import("../abilities/create-subspace-issue/contract.ts"),
  "suco/abilities/ensure-subspace-issue": () =>
    import("../abilities/ensure-subspace-issue/contract.ts"),
  "suco/abilities/update-subspace-issue": () =>
    import("../abilities/update-subspace-issue/contract.ts"),
  "suco/abilities/comment-on-subspace-issue": () =>
    import("../abilities/comment-on-subspace-issue/contract.ts"),
  "suco/abilities/find-subspace-projects": () =>
    import("../abilities/find-subspace-projects/contract.ts"),
  "suco/abilities/post-subspace-project-update": () =>
    import("../abilities/post-subspace-project-update/contract.ts"),
  "suco/abilities/find-subspace-decisions": () =>
    import("../abilities/find-subspace-decisions/contract.ts"),
  "suco/abilities/read-subspace-decision": () =>
    import("../abilities/read-subspace-decision/contract.ts"),
  "suco/abilities/propose-subspace-decision": () =>
    import("../abilities/propose-subspace-decision/contract.ts"),
  "suco/abilities/validate-config": () =>
    import("../abilities/validate-config/contract.ts"),
  "suco/abilities/watch-hosts": () =>
    import("../abilities/watch-hosts/contract.ts"),
  "suco/abilities/write-file": () =>
    import("../abilities/write-file/contract.ts"),
};

/** Where the user keeps abilities for all projects. */
const ownDirectory = Effect.gen(function* () {
  const paths = yield* Path.Path;
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the home directory of each OS, and the Effect version is pinned
  const home = yield* UserDirectories.make().home;
  return paths.join(home, ".agents/abilities");
});

const isProvided = (specifier: string) => Object.hasOwn(modules, specifier);

/** Add abilities of a Git repository to those of the user. */
export const addOwnAbilities = Effect.fnUntraced(function* (
  source: string,
  names: ReadonlyArray<string>,
) {
  const directory = yield* ownDirectory;
  return yield* addAbilities({ source, names, directory, isProvided });
});

/** The abilities of the project that Suco runs in. */
const projectAbilities = Effect.gen(function* () {
  const paths = yield* Path.Path;
  const { digestHex } = yield* Digest.Digest;
  const { root, id } = yield* projectOf(paths.resolve("."));
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the state directory of each OS, and the Effect version is pinned
  const state = yield* UserDirectories.make().state("suco");
  const name = yield* digestHex(Digest.sha256, new TextEncoder().encode(id));
  const abilities: ProjectAbilities = {
    project: id,
    source: paths.join(root, ".agents/abilities"),
    directory: paths.join(state, "trusted", name),
  };
  return abilities;
});

/** Trust abilities of this project, as their files are now. */
export const trustProjectAbilities = Effect.fnUntraced(function* (
  names: ReadonlyArray<string>,
) {
  return yield* trustAbilities(yield* projectAbilities, names, isProvided);
});

/** Check the abilities of this project for others, and write their index. */
export const shareProjectAbilities = Effect.gen(function* () {
  const paths = yield* Path.Path;
  const { root: directory } = yield* projectOf(paths.resolve("."));
  return yield* shareAbilities({ directory, modules, isProvided });
});

/** The abilities of the user, and then those of this project that they trust. */
const loaded = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  // Without a home directory, the user has no abilities of their own.
  const own = yield* ownDirectory.pipe(Effect.orElseSucceed(() => ""));
  const folders = yield* foldersIn(own);
  const names = new Set(folders.map(({ name }) => name));
  const trusted = Effect.gen(function* () {
    const project = yield* projectAbilities;
    // The home directory can be a project too.
    const isOwn = yield* fs.realPath(own).pipe(
      Effect.zipWith(fs.realPath(project.source), (a, b) => a === b),
      Effect.orElseSucceed(() => false),
    );
    return isOwn
      ? []
      : yield* trustedFolders(
          project,
          (name) => names.has(name) || isProvided(`suco/abilities/${name}`),
        );
  });
  return yield* loadAbilities(
    [
      ...folders,
      // Without a state directory, the user cannot have trusted any.
      ...(yield* trusted.pipe(Effect.orElseSucceed(() => []))),
    ],
    modules,
  );
});

/** Register every ability of Suco here. The catalogue works out the order. */
export const catalogueLayer = Layer.unwrap(
  loaded.pipe(
    Effect.map((others) =>
      Catalogue.layer<HostServices>(
        [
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
        ],
        others,
      ),
    ),
  ),
);
