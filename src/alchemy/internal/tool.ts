import * as AI from "@alchemy.run/ai";
import { Schema } from "effect";
import { type AbilityClass, labelOf } from "../../ability/index.ts";

/** Identifies the tool of an ability. */
export interface AbilityTool<Name extends string> {
  readonly "~suco/alchemy/Tool": Name;
}

/**
 * An ability as an Alchemy tool, for a process or a harness. The program that
 * runs it must provide the `layer` of the ability.
 */
export const asTool = <const Name extends string, I, O, E>(
  ability: AbilityClass<Name, I, O, E>,
) => {
  const { name, effect, input, output, error } = ability.contract;
  return AI.Tool<AbilityTool<Name>>()(
    name,
    {
      description: labelOf(ability.contract),
      // Alchemy uses these as they are, and a model gives and gets JSON.
      parameters: Schema.toCodecJson(input),
      success: Schema.toCodecJson(output),
      failure: Schema.toCodecJson(error),
      // A call that a crash cut off can have changed something already.
      replay: effect === "reads" ? "safe" : "unsafe",
    },
    ability.handler,
  );
};
