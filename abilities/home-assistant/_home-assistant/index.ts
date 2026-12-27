import { Cause, Config, Effect, Queue, Redacted, Ref, Schema } from "effect";
import { SecretMissing } from "suco";

/** Nothing has changed. `code` is there if it comes from Home Assistant. */
export class HomeAssistantFailed extends Schema.TaggedError<HomeAssistantFailed>()(
  "HomeAssistantFailed",
  { reason: Schema.String, code: Schema.optionalKey(Schema.String) },
) {}
export const failed = (reason: string, code?: string) =>
  HomeAssistantFailed.make({ reason, ...(code !== undefined && { code }) });

/** What each contract needs. */
export const HOME_ASSISTANT = {
  errors: [SecretMissing, HomeAssistantFailed],
  secrets: {
    HOME_ASSISTANT_TOKEN: "a long-lived access token, from your profile there",
  },
} as const;

const Fields = Schema.Record(Schema.String, Schema.Unknown);
type Message = typeof Fields.Type;
const Message = Schema.fromJsonString(Fields);
const Refusal = Schema.Struct({ code: Schema.String, message: Schema.String });
const Refused = Schema.Struct({ error: Refusal });

/**
 * Connect to Home Assistant, to ask it one thing after the other. This is the WebSocket API, because
 * the REST API does not say why an action failed, and knows nothing of integrations and areas.
 */
export const makeConnect = Effect.map(
  Config.String("HOME_ASSISTANT_URL").pipe(Config.withDefault("")),
  (setting) =>
    Effect.fnUntraced(function* (token: Redacted.Redacted) {
      const messages = yield* Queue.unbounded<string, HomeAssistantFailed>();
      const stop = (reason: string) =>
        Queue.failCauseUnsafe(messages, Cause.fail(failed(reason)));
      const socket = yield* Effect.acquireRelease(
        Effect.try({
          // It also takes an address with http or https.
          try: () => new WebSocket(setting.replace(/\/*$/u, "/api/websocket")),
          catch: () => failed("Set HOME_ASSISTANT_URL, such as http://ha:8123"),
        }),
        (open) => Effect.sync(() => open.close()),
      );
      socket.onmessage = ({ data }) =>
        Queue.offerUnsafe(messages, String(data));
      // `onclose` follows, but only this says why there is no connection.
      socket.onerror = (event) =>
        stop("message" in event ? String(event.message) : "No connection");
      socket.onclose = () => stop("The connection was closed");

      const send = Effect.fnUntraced(function* (message: Message) {
        socket.send(yield* Schema.encodeEffect(Message)(message));
      }, Effect.orDie);
      /** Wait for this message, and skip all others. */
      const receive = (isWanted: (message: Message) => boolean) =>
        Queue.take(messages).pipe(
          Effect.flatMap(Schema.decodeEffect(Message)),
          Effect.repeat({ until: isWanted }),
          Effect.catchTag("SchemaError", () =>
            failed("HOME_ASSISTANT_URL is not that of a Home Assistant"),
          ),
          Effect.timeoutOrElse({
            duration: "1 minute",
            orElse: () => failed("Home Assistant did not answer in a minute"),
          }),
        );

      yield* receive(({ type }) => type === "auth_required");
      yield* send({ type: "auth", access_token: Redacted.value(token) });
      const answer = yield* receive(({ type }) =>
        /^auth_(?:ok|invalid)$/u.test(String(type)),
      );
      if (answer["type"] !== "auth_ok") {
        return yield* failed(String(answer["message"]));
      }
      const ids = yield* Ref.make(0);
      return Effect.fnUntraced(
        function* <A>(
          command: string,
          result: Schema.Codec<A, unknown>,
          fields: Message = {},
        ) {
          const own = yield* Ref.updateAndGet(ids, (last) => last + 1);
          yield* send({ ...fields, id: own, type: command });
          const reply = yield* receive(
            ({ type, id }) => type === "result" && id === own,
          );
          if (reply["success"] === true) {
            return yield* Schema.decodeUnknownEffect(result)(reply["result"]);
          }
          const { error } = yield* Schema.decodeUnknownEffect(Refused)(reply);
          return yield* failed(error.message, error.code);
        },
        Effect.catchTag("SchemaError", ({ message }) =>
          failed(`Home Assistant gave another answer than usual: ${message}`),
        ),
      );
    }),
);
type Connect = Effect.Success<typeof makeConnect>;
export type Ask = Effect.Success<ReturnType<Connect>>;

const isUnknown = ({ code }: HomeAssistantFailed) => code === "unknown_command";
/** For a command that is not in the documentation: `null` if a version is without it. */
export const orNull = <A>(answer: Effect.Effect<A, HomeAssistantFailed>) =>
  answer.pipe(Effect.catchIf(isUnknown, () => Effect.succeed(null)));

/** The API gives this: https://developers.home-assistant.io/docs/api/websocket. */
export const State = Schema.Struct({
  entity_id: Schema.String,
  state: Schema.String,
  attributes: Schema.JsonObject,
  last_changed: Schema.String,
  /** Also new if only an attribute is, such as the brightness. */
  last_updated: Schema.String,
});
export type State = typeof State.Type;

export const readStates = (ask: Ask) => ask("get_states", Schema.Array(State));

export const findIn = (states: ReadonlyArray<State>) => (id: string) =>
  Effect.fromNullishOr(states.find((one) => one.entity_id === id)).pipe(
    Effect.mapError(() => failed(`Home Assistant has no entity ${id}`)),
  );

export const domainOf = (id: string) => id.split(".")[0] ?? "";
const PLACE = /^(?:person|device_tracker|zone)\b|_geocoded_location/iu;
/** If an entity or a domain says where somebody is. The app of a phone also has a sensor for that. */
export const isPlace = (text: string) => PLACE.test(text);

export const Text = Schema.NullOr(Schema.String);
export const textOf = (value: unknown) =>
  typeof value === "string" ? value : null;

export const describe = ({ entity_id: id, state, attributes }: State) => ({
  id,
  name: textOf(attributes["friendly_name"]) ?? id,
  // Home Assistant does not show it either.
  state: attributes["mode"] === "password" ? "a password" : state,
  unit: textOf(attributes["unit_of_measurement"]),
});
