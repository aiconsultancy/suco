import { Schema } from "effect";
import { Ability } from "suco";
import { HOME_ASSISTANT } from "../_home-assistant/index.ts";

const { Int, JsonObject, NullOr, Struct } = Schema;
export const Text = NullOr(Schema.String);

/** All of these have the names of Home Assistant. */
export const Status = Struct({
  version: Schema.String,
  state: Schema.String,
  recovery_mode: Schema.optionalKey(Schema.Boolean),
});
export const Entry = Struct({
  domain: Schema.String,
  title: Schema.String,
  state: Schema.String,
  reason: Text,
});
export const Issue = Struct({
  domain: Schema.String,
  issue_id: Schema.String,
  severity: Text,
  created: Schema.String,
  translation_placeholders: NullOr(JsonObject),
});
const Update = Struct({
  id: Schema.String,
  name: Schema.String,
  installed: Text,
  latest: Text,
});
const first100 = <S extends Schema.Top>(item: S) =>
  Struct({ first: Schema.Array(item), found: Int, more: Schema.Boolean });

export class CheckHomeAssistant extends Ability("check-home-assistant", {
  description:
    "What is wrong with this Home Assistant? Gives the integrations that do not work, the entities that are not available, the repairs that it asks for, and the updates that wait: at most the first 100 of each, and not what the user ignores or skips. An entity that is not available can also be a device that sleeps or has no power, and `null` in place of a list says that this version of Home Assistant does not tell it.",
  effect: "reads",
  input: {},
  output: {
    ...Status.fields,
    integrations: NullOr(first100(Entry)),
    unavailable: first100(Schema.String),
    repairs: NullOr(first100(Issue)),
    updates: first100(Update),
  },
  ...HOME_ASSISTANT,
}) {}
