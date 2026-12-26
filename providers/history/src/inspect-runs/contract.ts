import { Schema } from "effect";
import { Ability, AbilityReference } from "suco";
import { RootRun, RunHistoryUnavailable } from "suco/runs";

export class InspectRuns extends Ability("inspect-runs", {
  description:
    "Show the latest runs of an ability, a session or a trace, with every sub-ability each run called, its outcome and its failure reason.",
  effect: "reads",
  input: {
    ability: Schema.optionalKey(AbilityReference),
    session: Schema.optionalKey(Schema.String),
    trace: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    ),
  },
  output: { runs: Schema.Array(RootRun) },
  errors: [RunHistoryUnavailable],
}) {}
