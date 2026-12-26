import { Provider } from "suco";
import { Read1PasswordSecretImplementation } from "./src/read-1password-secret/run.ts";
import { ReadFnoxSecretImplementation } from "./src/read-fnox-secret/run.ts";
import { ReadValsSecretImplementation } from "./src/read-vals-secret/run.ts";

export * from "./src/read-1password-secret/contract.ts";
export * from "./src/read-fnox-secret/contract.ts";
export * from "./src/read-vals-secret/contract.ts";
export {
  Read1PasswordSecretImplementation,
  ReadFnoxSecretImplementation,
  ReadValsSecretImplementation,
};

/** Secret readers. Suco calls them, and no agent can. */
export const provider = Provider("secrets", {
  abilities: [
    Read1PasswordSecretImplementation,
    ReadFnoxSecretImplementation,
    ReadValsSecretImplementation,
  ],
});
