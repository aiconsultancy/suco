import { Provider } from "suco";
import { ReplaceFileLive } from "./src/replace-file/live.ts";
import { ValidateConfigLive } from "./src/validate-config/live.ts";
import { WriteFileLive } from "./src/write-file/live.ts";

export * from "./src/replace-file/contract.ts";
export * from "./src/validate-config/contract.ts";
export * from "./src/write-file/contract.ts";
export { ReplaceFileLive, ValidateConfigLive, WriteFileLive };

/** Abilities that read, check and write files. */
export const provider = Provider("files", {
  abilities: [WriteFileLive, ReplaceFileLive, ValidateConfigLive],
});
