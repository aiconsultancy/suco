import { Schema } from "effect";
import { Ability } from "../../ability/index.ts";
import { Host, PingHost, PingUnavailable } from "../ping-host/contract.ts";
import {
  ConfigInvalid,
  ConfigUnreadable,
  ValidateConfig,
} from "../validate-config/contract.ts";
import { FileNotWritten, WriteFile } from "../write-file/contract.ts";

/** The config file that `check-hosts` reads. */
export const HostList = Schema.Struct({ hosts: Schema.Array(Host) });

export const HostReport = Schema.Struct({
  reachable: Schema.Array(Host),
  unreachable: Schema.Array(Host),
});

export class CheckHosts extends Ability("check-hosts", {
  description:
    "Read a YAML or JSON file with a `hosts` list, ping every host in parallel, and write a JSON report.",
  effect: "writes",
  input: {
    configPath: Schema.NonEmptyString,
    reportPath: Schema.NonEmptyString,
  },
  output: HostReport.fields,
  errors: [ConfigUnreadable, ConfigInvalid, PingUnavailable, FileNotWritten],
  uses: [ValidateConfig, PingHost, WriteFile],
}) {}
