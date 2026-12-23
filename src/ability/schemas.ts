import { Schema } from "effect";

/** Names an ability, its folder, its MCP tool and its CLI argument. */
export const AbilityName = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
);

/** What an ability may do to the world, from least to most severe. */
export const AbilityEffect = Schema.Literals(["reads", "writes", "destroys"]);
export type AbilityEffect = typeof AbilityEffect.Type;
