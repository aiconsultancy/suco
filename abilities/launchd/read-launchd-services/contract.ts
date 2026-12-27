import { Schema } from "effect";
import { Ability } from "suco";
import { LaunchdFailed } from "../_launchd/errors.ts";
import { about } from "../_launchd/schemas.ts";

export class ReadLaunchdServices extends Ability("read-launchd-services", {
  description:
    "Which launchd services are in `~/Library/LaunchAgents` of the user of this Mac, do they run, and what was their last exit code?",
  effect: "reads",
  input: {},
  output: {
    services: Schema.Struct({
      label: Schema.String,
      file: Schema.String,
      problem: about(Schema.String, "Why Suco cannot read the file"),
      command: Schema.String.pipe(Schema.Array, Schema.NullOr).annotate({
        description:
          "Null if the file does not say it, or if Suco cannot read it",
      }),
      loaded: Schema.Boolean,
      pid: about(Schema.Int, "Only there if it runs now"),
      lastExitCode: about(
        Schema.Int,
        "A negative number is the signal that stopped it. It is also 0 if the service has not run yet",
      ),
    }).pipe(Schema.Array),
  },
  errors: [LaunchdFailed],
}) {}
