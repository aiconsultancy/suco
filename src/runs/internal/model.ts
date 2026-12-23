import * as Domain from "@alchemy.run/domain";
import { Run } from "./run.ts";
import { RunTree, AbilityHistory } from "./views.ts";

export class Runs extends Domain.Model("Runs", {
  aggregates: [Run],
  views: [RunTree, AbilityHistory],
}) {}

export class RunsApi extends Domain.Api("RunsApi", { model: Runs }) {}
