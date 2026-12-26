import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { HostResult, ScriptOptions, SshHost } from "../../client/index.ts";

export class RunOnHosts extends Ability("run-on-hosts", {
  description:
    "Run a shell script on one or more hosts over SSH, at the same time, and give the exit code and the output of each. The script is run with `sh`. A host that fails or does not answer does not stop the others.",
  effect: "destroys",
  input: {
    // With `NonEmptyArray`, the tool would describe a host two times.
    hosts: Schema.Array(SshHost).check(Schema.isMinLength(1)),
    ...ScriptOptions.fields,
    atOnce: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).annotate(
        { description: "How many hosts at the same time. Default: 8" },
      ),
    ),
  },
  output: {
    results: Schema.Array(HostResult),
    failed: Schema.Array(Schema.String).annotate({
      description: "The names of the hosts whose result is not ok",
    }),
  },
  errors: [CommandFailed],
}) {}
