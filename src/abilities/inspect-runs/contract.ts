import { Schema } from "effect";
import { Ability, AbilityName } from "../../ability/index.ts";
import { RootRun, RunHistoryUnavailable } from "../../runs/index.ts";

export class InspectRuns extends Ability("inspect-runs", {
  description:
    "Show the latest runs of an ability with every sub-ability each run called, its outcome and its failure reason. History covers this process only.",
  effect: "reads",
  input: { ability: AbilityName },
  output: { runs: Schema.Array(RootRun) },
  errors: [RunHistoryUnavailable],
}) {}
