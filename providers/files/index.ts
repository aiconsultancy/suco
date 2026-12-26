import { Provider } from "suco";
import { ReplaceFileImplementation } from "./src/replace-file/run.ts";
import { ValidateConfigImplementation } from "./src/validate-config/run.ts";
import { WriteFileImplementation } from "./src/write-file/run.ts";

export * from "./src/replace-file/contract.ts";
export * from "./src/validate-config/contract.ts";
export * from "./src/write-file/contract.ts";
export {
  ReplaceFileImplementation,
  ValidateConfigImplementation,
  WriteFileImplementation,
};

/** Abilities that read, check and write files. */
export const provider = Provider("files", {
  abilities: [
    WriteFileImplementation,
    ReplaceFileImplementation,
    ValidateConfigImplementation,
  ],
});
