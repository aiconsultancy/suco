import { Schema } from "effect";
import { Ability } from "suco";
import {
  ConfigInvalid,
  ConfigUnreadable,
  FileNotWritten,
  ReplaceFile,
  ValidateConfig,
} from "suco/files";
import { Host } from "../../client/index.ts";
import { PingHost, PingUnavailable } from "../ping-host/contract.ts";

/** The config file that `check-hosts` reads. */
export const HostList = Schema.Struct({ hosts: Schema.Array(Host) });

export const HostReport = Schema.Struct({
  reachable: Schema.Array(Host),
  unreachable: Schema.Array(Host),
});

export class CheckHosts extends Ability("check-hosts", {
  description:
    "Read a YAML or JSON file with a `hosts` list, ping every host in parallel, and write a JSON report, which replaces the last one.",
  effect: "writes",
  input: {
    configPath: Schema.NonEmptyString,
    reportPath: Schema.NonEmptyString,
  },
  output: HostReport.fields,
  errors: [ConfigUnreadable, ConfigInvalid, PingUnavailable, FileNotWritten],
  uses: [ValidateConfig, PingHost, ReplaceFile],
}) {}
