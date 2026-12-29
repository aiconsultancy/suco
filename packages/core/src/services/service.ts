import { Effect, Predicate, Schema, type Scope } from "effect";
import {
  EventServiceContractViolation,
  EventServiceFailed,
  InvalidEventServiceInput,
} from "./errors.ts";

type Fields = Schema.Struct.Fields;
type PureFields = Readonly<Record<string, Schema.Codec<unknown, unknown>>>;
type EventMap = Readonly<Record<string, PureFields>>;

/** Runtime callback passed to an event service's `start` implementation. */
export interface EventRuntime<Events extends EventMap = EventMap> {
  readonly emit: <const Type extends keyof Events & string>(
    type: Type,
    payload: Schema.Struct<Events[Type]>["Type"],
  ) => Effect.Effect<void>;
  readonly fail: (reason: string) => Effect.Effect<never, EventServiceFailed>;
}

/** Erased runtime interface used by the daemon supervisor to drive any loaded service. */
export interface AnyEventRuntime {
  readonly emit: (type: string, payload: Schema.Json) => Effect.Effect<void>;
  readonly fail: (reason: string) => Effect.Effect<void>;
}

/** Public contract describing an event service's config and emitted event schemas. */
export interface EventServiceContract<
  Name extends string = string,
  Config extends Schema.Top = Schema.Top,
> {
  readonly name: Name;
  readonly description: string;
  readonly config: Config;
  readonly events: Readonly<Record<string, Schema.Top>>;
}

/** Contract-only shape shared by declared event services and implementations. */
export interface AnyEventService {
  readonly contract: EventServiceContract;
}

/** Marks what `implement` returns. */
const ServiceImplementation: unique symbol = Symbol(
  "suco/services/Implementation",
);

/** Erased event service implementation registered and started by the daemon. */
export interface EventServiceImplementation<
  Err = unknown,
  R = never,
> extends AnyEventService {
  readonly [ServiceImplementation]: true;
  readonly start: (
    config: unknown,
    runtime: AnyEventRuntime,
  ) => Effect.Effect<
    void,
    InvalidEventServiceInput | EventServiceFailed | Err,
    R | Scope.Scope
  >;
}

/** Event service implementation retaining the declared service name. */
export interface NamedEventServiceImplementation<
  Name extends string,
  Err = never,
  R = never,
> extends EventServiceImplementation<Err, R> {
  readonly contract: EventServiceContract<Name>;
}

/** Whether a value of unknown origin comes from `EventService(...).implement(...)`. */
export const isEventServiceImplementation = (
  value: unknown,
): value is EventServiceImplementation =>
  Predicate.hasProperty(value, ServiceImplementation);

/** `Schema.Struct({})` accepts any value, so no fields means a closed object. */
function structOf<F extends PureFields>(
  fields: F,
): Schema.Codec<Schema.Struct<F>["Type"], Schema.Struct<F>["Encoded"]>;
function structOf(fields: PureFields): Schema.Top {
  return Object.keys(fields).length === 0
    ? Schema.Record(Schema.String, Schema.Never)
    : Schema.Struct(fields);
}

/** Start callback signature supplied to `EventService(...).implement(start)`. */
export type EventServiceStart<
  Config extends PureFields,
  Events extends EventMap,
  Err = never,
> = (
  config: Schema.Struct<Config>["Type"],
  runtime: EventRuntime<Events>,
) => Effect.Effect<void, Err, Scope.Scope>;

/** What `EventService` returns: contract metadata plus `.implement(start)`. */
export interface DeclaredEventService<
  Name extends string,
  Config extends PureFields,
  Events extends EventMap,
> {
  readonly contract: EventServiceContract<
    Name,
    Schema.Codec<
      Schema.Struct<Config>["Type"],
      Schema.Struct<Config>["Encoded"]
    >
  >;
  /** Implement the service start logic. Runs inside the instance `Scope.Scope`. */
  readonly implement: <Err = never>(
    start: EventServiceStart<Config, Events, Err>,
  ) => NamedEventServiceImplementation<Name, Err>;
}

/**
 * Declare an event service: a named source of live events with Schema-validated
 * configuration and event payloads. `implement` supplies `start(config, runtime)`.
 */
export const EventService = <
  const Name extends string,
  const Config extends PureFields,
  const Events extends EventMap,
>(
  name: Name,
  options: {
    readonly description: string;
    readonly config: Config;
    readonly events: Events;
  },
): DeclaredEventService<Name, Config, Events> => {
  const configSchema = structOf(options.config);
  const eventEntries = Object.entries(options.events).map(
    ([eventName, fields]) => [eventName, structOf(fields)] as const,
  );
  const eventSchemas = Object.fromEntries(eventEntries);

  const contract: EventServiceContract<
    Name,
    Schema.Codec<
      Schema.Struct<Config>["Type"],
      Schema.Struct<Config>["Encoded"]
    >
  > = {
    name,
    description: options.description,
    config: configSchema,
    events: eventSchemas,
  };

  const decodeConfig = Schema.decodeUnknownEffect(
    Schema.toCodecJson(configSchema),
    { onExcessProperty: "error", errors: "all" },
  );

  const eventCodecs = new Map(
    eventEntries.map(([eventName, schema]) => [
      eventName,
      {
        check: Schema.decodeUnknownEffect(Schema.toType(schema)),
        encode: Schema.encodeUnknownEffect(Schema.toCodecJson(schema)),
      },
    ]),
  );

  const violation = (part: "config" | "event", issue: string, event?: string) =>
    Effect.die(
      EventServiceContractViolation.make({
        service: name,
        part,
        ...(event === undefined ? {} : { event }),
        issue,
      }),
    );

  const implement = <Err = never>(
    start: EventServiceStart<Config, Events, Err>,
  ): NamedEventServiceImplementation<Name, Err> => {
    const erasedStart: EventServiceImplementation<Err>["start"] = (
      rawConfig,
      runtime,
    ) =>
      decodeConfig(rawConfig).pipe(
        Effect.mapError(({ message }) =>
          InvalidEventServiceInput.make({
            service: name,
            part: "config",
            issue: message,
          }),
        ),
        Effect.flatMap((config) => {
          const typedRuntime: EventRuntime<Events> = {
            emit: Effect.fnUntraced(function* (type, payload) {
              const codec = eventCodecs.get(type);
              if (codec === undefined) {
                return yield* violation(
                  "event",
                  `Undeclared event type "${type}".`,
                  type,
                );
              }
              const checked = yield* codec
                .check(payload)
                .pipe(
                  Effect.catch(({ message }) =>
                    violation("event", message, type),
                  ),
                );
              const encoded = yield* codec
                .encode(checked)
                .pipe(
                  Effect.catch(({ message }) =>
                    violation("event", message, type),
                  ),
                );
              yield* runtime.emit(type, encoded);
            }),
            fail: (reason) =>
              runtime
                .fail(reason)
                .pipe(
                  Effect.andThen(
                    Effect.fail(
                      EventServiceFailed.make({ service: name, reason }),
                    ),
                  ),
                ),
          };

          return start(config, typedRuntime);
        }),
      );

    return {
      [ServiceImplementation]: true,
      contract,
      start: erasedStart,
    };
  };

  return {
    contract,
    implement,
  };
};

// Keep Fields referenced only if needed by callers via type exports.
export type { Fields as EventServiceFields };
