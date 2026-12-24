import { Schema } from "effect";
import { Ability, AbilityReference } from "../../ability/index.ts";
import { RootRun, RunHistoryUnavailable } from "../../runs/service.ts";

export class InspectRuns extends Ability("inspect-runs", {
  description:
    "Show the latest runs of an ability with every sub-ability each run called, its outcome and its failure reason.",
  effect: "reads",
  input: { ability: AbilityReference },
  output: { runs: Schema.Array(RootRun) },
  errors: [RunHistoryUnavailable],
}) {}
