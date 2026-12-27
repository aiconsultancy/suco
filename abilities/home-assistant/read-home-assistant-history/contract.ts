import { Schema } from "effect";
import { Ability } from "suco";
import { HOME_ASSISTANT, Text } from "../_home-assistant/index.ts";

const { DateTimeUtcFromString: Time, optionalKey } = Schema;
const Change = Schema.Struct({ at: Schema.String, state: Schema.String });

export class ReadHomeAssistantHistory extends Ability(
  "read-home-assistant-history",
  {
    description:
      "When did one entity of Home Assistant change, and to what, such as a door last night? Give its exact ID, and the time with the offset from UTC, as 2026-12-26T20:00:00+01:00: without `to`, it ends now. `changes` starts with the state at `from` and has at most the last 200 of `found`, but Home Assistant forgets all after about 10 days.",
    effect: "reads",
    input: { entity: Schema.String, from: Time, to: optionalKey(Time) },
    output: {
      id: Schema.String,
      name: Schema.String,
      unit: Text,
      changes: Schema.Array(Change),
      found: Schema.Int,
      more: Schema.Boolean,
      lowest: optionalKey(Schema.Finite),
      highest: optionalKey(Schema.Finite),
    },
    ...HOME_ASSISTANT,
  },
) {}
