import { Provider } from "suco";
import { Read1PasswordSecretLive } from "./src/read-1password-secret/live.ts";
import { ReadFnoxSecretLive } from "./src/read-fnox-secret/live.ts";
import { ReadValsSecretLive } from "./src/read-vals-secret/live.ts";

export * from "./src/read-1password-secret/contract.ts";
export * from "./src/read-fnox-secret/contract.ts";
export * from "./src/read-vals-secret/contract.ts";
export { Read1PasswordSecretLive, ReadFnoxSecretLive, ReadValsSecretLive };

/** Secret readers. Suco calls them, and no agent can. */
export const provider = Provider("secrets", {
  abilities: [Read1PasswordSecretLive, ReadFnoxSecretLive, ReadValsSecretLive],
});
