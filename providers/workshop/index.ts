import { Provider } from "suco";
import { CreateAbilityLive } from "./src/create-ability/live.ts";
import { FindRepeatedWorkLive } from "./src/find-repeated-work/live.ts";
import { FindSharedAbilitiesLive } from "./src/find-shared-abilities/live.ts";

export * from "./src/create-ability/contract.ts";
export * from "./src/find-repeated-work/contract.ts";
export * from "./src/find-shared-abilities/contract.ts";
export { CreateAbilityLive, FindRepeatedWorkLive, FindSharedAbilitiesLive };

/** Abilities that find or make other abilities. */
export const provider = Provider("workshop", {
  abilities: [CreateAbilityLive, FindSharedAbilitiesLive, FindRepeatedWorkLive],
});
