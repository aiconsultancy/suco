import { Provider } from "suco";
import { CheckHostsLive } from "./src/check-hosts/live.ts";
import { PingHostLive } from "./src/ping-host/live.ts";
import { WatchHostsLive } from "./src/watch-hosts/live.ts";

export * from "./src/check-hosts/contract.ts";
export * from "./src/ping-host/contract.ts";
export * from "./src/watch-hosts/contract.ts";
export { CheckHostsLive, PingHostLive, WatchHostsLive };

/** Abilities that check if hosts answer. */
export const provider = Provider("hosts", {
  abilities: [PingHostLive, CheckHostsLive, WatchHostsLive],
});
