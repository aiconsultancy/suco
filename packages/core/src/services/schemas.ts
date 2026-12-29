import { Schema } from "effect";

/** Names an event service type or instance. */
export const ServiceName = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
);
export type ServiceName = typeof ServiceName.Type;

/** Names an event type emitted by an event service. */
export const EventType = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
);
export type EventType = typeof EventType.Type;
