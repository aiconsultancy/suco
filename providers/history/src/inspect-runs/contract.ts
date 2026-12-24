import { Schema } from "effect";
import { Ability, AbilityReference } from "suco";
import { RootRun, RunHistoryUnavailable } from "suco/runs";

export class InspectRuns extends Ability("inspect-runs", {
  description:
    "Show the latest runs of an ability with every sub-ability each run called, its outcome and its failure reason.",
  effect: "reads",
  input: { ability: AbilityReference },
  output: { runs: Schema.Array(RootRun) },
  errors: [RunHistoryUnavailable],
}) {}
