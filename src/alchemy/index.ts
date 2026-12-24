import { RunLog } from "../runs/service.ts";

export { runStep } from "./internal/step.ts";
export { type AbilityTool, asTool } from "./internal/tool.ts";

/** Lets abilities run where Suco cannot keep their history. */
export const withoutHistory = RunLog.layerNoop;
