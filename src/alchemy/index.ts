import { RunLog } from "../runs/service.ts";

export { sqlHistory } from "./internal/history.ts";
export { sqlState } from "./internal/state.ts";
export { runStep } from "./internal/step.ts";
export { type AbilityTool, asTool } from "./internal/tool.ts";

/** Lets abilities run where Suco cannot keep their history. */
export const withoutHistory = RunLog.layerNoop;
