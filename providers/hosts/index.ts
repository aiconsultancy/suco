import { Provider } from "suco";
import { CheckHostsLive } from "./src/check-hosts/live.ts";
import { PingHostLive } from "./src/ping-host/live.ts";
import { RunOnHostsLive } from "./src/run-on-hosts/live.ts";
import { WatchHostsLive } from "./src/watch-hosts/live.ts";

export { Host, HostResult, makeRunOnHost, SshHost } from "./client/index.ts";
export * from "./src/check-hosts/contract.ts";
export * from "./src/ping-host/contract.ts";
export * from "./src/run-on-hosts/contract.ts";
export * from "./src/watch-hosts/contract.ts";
export { CheckHostsLive, PingHostLive, RunOnHostsLive, WatchHostsLive };

/** Abilities that check if hosts answer, and run scripts on them. */
export const provider = Provider("hosts", {
  abilities: [PingHostLive, CheckHostsLive, WatchHostsLive, RunOnHostsLive],
});
