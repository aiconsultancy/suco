import type * as BunServices from "@effect/platform-bun/BunServices";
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
import type { Linear } from "../linear/index.ts";
import type { RunLog } from "../runs/index.ts";

/** What every ability can use besides other abilities. */
type HostServices = BunServices.BunServices | RunLog | Linear;

/** Register every ability here. The catalogue works out the order. */
export const catalogueLayer = Catalogue.layer<HostServices>([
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
]);
