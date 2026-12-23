import type * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Layer, Path } from "effect";
import { UserDirectories } from "effect/persistence";
import { CheckHostsLive } from "../abilities/check-hosts/live.ts";
import { CreateAbilityLive } from "../abilities/create-ability/live.ts";
import { CreateLinearIssueLive } from "../abilities/create-linear-issue/live.ts";
import { EnsureLinearIssueLive } from "../abilities/ensure-linear-issue/live.ts";
import { FindLinearIssuesLive } from "../abilities/find-linear-issues/live.ts";
import { InspectRunsLive } from "../abilities/inspect-runs/live.ts";
import { PingHostLive } from "../abilities/ping-host/live.ts";
import { ValidateConfigLive } from "../abilities/validate-config/live.ts";
import { WatchHostsLive } from "../abilities/watch-hosts/live.ts";
import { WriteFileLive } from "../abilities/write-file/live.ts";
import { Catalogue } from "../catalogue/index.ts";
import { loadAbilities, type Modules } from "../library/index.ts";
import type { Linear } from "../linear/index.ts";
import type { RunLog } from "../runs/index.ts";

/** What every ability can use besides other abilities. */
type HostServices = BunServices.BunServices | RunLog | Linear;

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
  "suco/abilities/inspect-runs": () =>
    import("../abilities/inspect-runs/contract.ts"),
  "suco/abilities/ping-host": () =>
    import("../abilities/ping-host/contract.ts"),
  "suco/abilities/validate-config": () =>
    import("../abilities/validate-config/contract.ts"),
  "suco/abilities/watch-hosts": () =>
    import("../abilities/watch-hosts/contract.ts"),
  "suco/abilities/write-file": () =>
    import("../abilities/write-file/contract.ts"),
};

/** The abilities that the user keeps for all projects. */
const ownAbilities = Effect.gen(function* () {
  const paths = yield* Path.Path;
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the home directory of each OS, and the Effect version is pinned
  const home = yield* UserDirectories.make().home;
  return yield* loadAbilities(paths.join(home, ".agents/abilities"), modules);
  // Without a home directory, the user has no abilities of their own.
}).pipe(Effect.orElseSucceed(() => []));

/** Register every ability of Suco here. The catalogue works out the order. */
export const catalogueLayer = Layer.unwrap(
  ownAbilities.pipe(
    Effect.map((own) =>
      Catalogue.layer<HostServices>(
        [
          WriteFileLive,
          PingHostLive,
          ValidateConfigLive,
          CheckHostsLive,
          WatchHostsLive,
          CreateAbilityLive,
          InspectRunsLive,
          FindLinearIssuesLive,
          CreateLinearIssueLive,
          EnsureLinearIssueLive,
        ],
        own,
      ),
    ),
  ),
);
