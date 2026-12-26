import { Provider } from "suco";
import { CreateAbilityImplementation } from "./src/create-ability/run.ts";
import { FindRepeatedWorkImplementation } from "./src/find-repeated-work/run.ts";
import { FindSharedAbilitiesImplementation } from "./src/find-shared-abilities/run.ts";

export * from "./src/create-ability/contract.ts";
export * from "./src/find-repeated-work/contract.ts";
export * from "./src/find-shared-abilities/contract.ts";
export {
  CreateAbilityImplementation,
  FindRepeatedWorkImplementation,
  FindSharedAbilitiesImplementation,
};

/** Abilities that find or make other abilities. */
export const provider = Provider("workshop", {
  abilities: [
    CreateAbilityImplementation,
    FindSharedAbilitiesImplementation,
    FindRepeatedWorkImplementation,
  ],
});
