import { Schema } from "effect";

/** An ability cannot read or change what it remembers. */
export class StateUnavailable extends Schema.TaggedError<StateUnavailable>()(
  "StateUnavailable",
  { ability: Schema.String, reason: Schema.String },
) {}
