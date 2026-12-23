import type { BunServices } from "@effect/platform-bun";
import { CheckHostsLive } from "../abilities/check-hosts/live.ts";
import { CreateAbilityLive } from "../abilities/create-ability/live.ts";
import { InspectRunsLive } from "../abilities/inspect-runs/live.ts";
import { PingHostLive } from "../abilities/ping-host/live.ts";
import { ValidateConfigLive } from "../abilities/validate-config/live.ts";
import { WriteFileLive } from "../abilities/write-file/live.ts";
import { Catalogue } from "../catalogue/index.ts";
import type { RunLog } from "../runs/index.ts";

/** What every ability can use besides other abilities. */
type HostServices = BunServices.BunServices | RunLog;

/** Register every ability here. The catalogue works out the order. */
export const catalogueLayer = Catalogue.layer<HostServices>([
  WriteFileLive,
  PingHostLive,
  ValidateConfigLive,
  CheckHostsLive,
  CreateAbilityLive,
  InspectRunsLive,
]);
