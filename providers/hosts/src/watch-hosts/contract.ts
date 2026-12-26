import { Schema } from "effect";
import { Ability, StateUnavailable } from "suco";
import { Host } from "../../client/index.ts";
import { PingHost, PingUnavailable } from "../ping-host/contract.ts";

export const HostChange = Schema.Struct({
  host: Host,
  reachable: Schema.Boolean,
  /** Null if this is the first check of the host. */
  before: Schema.NullOr(Schema.Boolean),
});

export class WatchHosts extends Ability("watch-hosts", {
  description:
    "Ping hosts and report only what changed since the last check in this project: hosts that stopped or started to answer, and hosts that are new.",
  effect: "reads",
  input: { hosts: Schema.Array(Host) },
  output: { changes: Schema.Array(HostChange) },
  errors: [PingUnavailable, StateUnavailable],
  uses: [PingHost],
  state: {
    fields: { reachable: Schema.Record(Schema.String, Schema.Boolean) },
    initial: { reachable: {} },
  },
  keepResults: 20,
}) {}
