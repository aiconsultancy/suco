import { Schema } from "effect";

/** Configuration or payload given to an event service does not match its Schema. */
export class InvalidEventServiceInput extends Schema.TaggedError<InvalidEventServiceInput>()(
  "InvalidEventServiceInput",
  {
    service: Schema.String,
    part: Schema.Literals(["config", "event"]),
    event: Schema.optionalKey(Schema.String),
    issue: Schema.String,
  },
) {}

/** An event service failed to start or reported a fatal runtime failure. */
export class EventServiceFailed extends Schema.TaggedError<EventServiceFailed>()(
  "EventServiceFailed",
  {
    service: Schema.String,
    reason: Schema.String,
  },
) {}

/** A defect: code implemented or called an event service against its own contract. */
export class EventServiceContractViolation extends Schema.TaggedError<EventServiceContractViolation>()(
  "EventServiceContractViolation",
  {
    service: Schema.String,
    part: Schema.Literals(["config", "event"]),
    event: Schema.optionalKey(Schema.String),
    issue: Schema.String,
  },
) {}
