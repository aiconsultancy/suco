import { Schema, SchemaGetter } from "effect";

/** Names an ability, its folder, its MCP tool and its CLI argument. */
export const AbilityName = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
);

/** Who an ability comes from. It is before the name, as in `laranja/say-hello`. */
export const Namespace = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
);

/** The name of an MCP tool cannot have a `/`. */
export const toolNameOf = (ability: string) => ability.replace("/", "_");

/** The name of an ability with its namespace, or the name of its MCP tool. */
export const AbilityReference = Schema.String.check(
  Schema.isMaxLength(129),
  Schema.isPattern(
    /^(?:[a-z0-9]+(?:-[a-z0-9]+)*[/_])?[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u,
  ),
).pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((name) => name.replace("_", "/")),
    encode: SchemaGetter.passthrough(),
  }),
);

/** What an ability may do to the world, from least to most severe. */
export const AbilityEffect = Schema.Literals(["reads", "writes", "destroys"]);
export type AbilityEffect = typeof AbilityEffect.Type;
