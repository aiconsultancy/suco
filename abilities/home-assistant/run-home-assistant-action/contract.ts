import { Schema } from "effect";
import { Ability } from "suco";
import { HOME_ASSISTANT } from "../_home-assistant/index.ts";

const { Json, JsonObject, optionalKey } = Schema;

const Entity = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  before: Schema.String,
  after: Schema.String,
  changed: Schema.Boolean,
});

/** The action was sent, and can have done something. Look at the entities before you try again. */
export class ActionUncertain extends Schema.TaggedError<ActionUncertain>()(
  "ActionUncertain",
  { reason: Schema.String },
) {}

export class RunHomeAssistantAction extends Ability(
  "run-home-assistant-action",
  {
    description:
      'Do something in this home with Home Assistant, such as switch a light, set a temperature or send a notification, but also open a door or a lock, or turn off an alarm. Give an `action` such as `light.turn_on`, what else it needs as `data`, such as {"brightness_pct":40}, and the IDs of the `entities`, of which `after` is the state at most 3 seconds later, and `changed` is also true if only an attribute is new. A script, a scene or an automation can also change other things, and the answer does not have them.',
    effect: "destroys",
    input: {
      action: Schema.String,
      entities: optionalKey(Schema.NonEmptyArray(Schema.String)),
      data: optionalKey(JsonObject),
    },
    output: { entities: Schema.Array(Entity), response: optionalKey(Json) },
    ...HOME_ASSISTANT,
    errors: [...HOME_ASSISTANT.errors, ActionUncertain],
  },
) {}
