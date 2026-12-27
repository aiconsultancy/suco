import { Schema } from "effect";
import { Ability } from "suco";
import { HOME_ASSISTANT, Text } from "../_home-assistant/index.ts";

const { Int, JsonObject, optionalKey } = Schema;
const text = (description: string) =>
  optionalKey(Schema.NonEmptyString.annotate({ description }));

const Entity = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: Schema.String,
  unit: Text,
  class: Text,
  area: Text,
  since: Schema.String,
  attributes: optionalKey(JsonObject),
});

export class FindHomeAssistantEntities extends Ability(
  "find-home-assistant-entities",
  {
    description:
      "Which lights, switches, sensors, doors and other devices does this home have in Home Assistant, and what is their state now? Without a filter it lists all, with `attributes` also all else that is known, such as the brightness, and at most 100: to get the next ones, give `next` as `from`. `areasKnown` is false if this version of Home Assistant does not tell the areas.",
    effect: "reads",
    input: {
      domain: text(
        "The kind, which is the start of each ID, as in `light`. Only with `person`, `device_tracker` or `zone` do you get where people are",
      ),
      area: text("The name of a room or another area"),
      state: text("Exact. An open door is `on` in binary_sensor"),
      words: text("All of them are in the ID, name, area or class"),
      attributes: optionalKey(Schema.Boolean),
      from: text("The `next` of the last call"),
    },
    output: {
      entities: Schema.Array(Entity),
      found: Int,
      next: Text,
      areasKnown: Schema.Boolean,
    },
    ...HOME_ASSISTANT,
  },
) {}
