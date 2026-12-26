import { Provider } from "suco";
import { CheckHostsImplementation } from "./src/check-hosts/run.ts";
import { PingHostImplementation } from "./src/ping-host/run.ts";
import { WatchHostsImplementation } from "./src/watch-hosts/run.ts";

export {
  Host,
  HostResult,
  HostsFailed,
  makeAskHosts,
  makeRunOnHost,
  ScriptOptions,
  SshHost,
  SshHosts,
} from "./client/index.ts";
export * from "./src/check-hosts/contract.ts";
export * from "./src/ping-host/contract.ts";
export * from "./src/watch-hosts/contract.ts";
export {
  CheckHostsImplementation,
  PingHostImplementation,
  WatchHostsImplementation,
};

/** Abilities that check if hosts answer. The rest is for abilities that work over SSH. */
export const provider = Provider("hosts", {
  abilities: [
    PingHostImplementation,
    CheckHostsImplementation,
    WatchHostsImplementation,
  ],
});
