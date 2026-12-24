import type { AbilityContract } from "../service.ts";

/** The names of the errors that an ability declares. */
export const errorNamesOf = ({ errors }: AbilityContract) =>
  errors.map(({ identifier }) => identifier);

/** What an agent reads about an ability before it calls one. */
export const labelOf = (contract: AbilityContract) => {
  const errors = errorNamesOf(contract);
  const label = `${contract.description} Effect: ${contract.effect}.`;
  return errors.length === 0
    ? label
    : `${label} Can fail with ${errors.join(", ")}.`;
};
