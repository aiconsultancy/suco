import { Effect } from "effect";
import { Activity } from "effect/workflow";
import { type AbilityClass, checkedBefore } from "../../ability/index.ts";

/**
 * Run an ability as one step of a durable workflow. When the workflow resumes,
 * a step that ended gives its stored result, and does not run again.
 *
 * The result is stored under `name`, so each step of a workflow needs its own:
 * with the same name, a second step gets the result of the first. A step that a
 * crash cut off runs again from its start, with all the abilities that it uses.
 */
export const runStep = Effect.fnUntraced(function* <
  const Name extends string,
  I,
  O,
  E,
>(name: string, ability: AbilityClass<Name, I, O, E>, input: I) {
  const run = yield* ability.handler;
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- Alchemy runs workflows of effect/workflow, and the Effect version is pinned
  return yield* Activity.make({
    name,
    success: checkedBefore(ability.contract.output),
    error: checkedBefore(ability.contract.error),
    execute: run(input),
  });
});
