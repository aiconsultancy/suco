// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
} from "effect/http";
import { AppConfig } from "../config/index.ts";
import { LinearAccessDenied, LinearRequestFailed } from "./errors.ts";

const TIMEOUT = "10 seconds";

const GraphQLError = Schema.Struct({
  message: Schema.String,
  extensions: Schema.optionalKey(
    Schema.Struct({
      code: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
    }),
  ),
});

/** Linear puts its errors here, also when the HTTP status is 200. */
const Reply = Schema.Struct({
  data: Schema.optionalKey(Schema.Unknown),
  errors: GraphQLError.pipe(Schema.Array, Schema.optionalKey),
});

interface LinearContract {
  /** Send one GraphQL document and decode its `data`. */
  readonly request: <A, I>(
    document: string,
    variables: Schema.JsonObject,
    data: Schema.Codec<A, I>,
  ) => Effect.Effect<A, LinearAccessDenied | LinearRequestFailed>;
}

/** The GraphQL API of the Linear workspace that `LINEAR_API_KEY` opens. */
export class Linear extends Context.Service<Linear, LinearContract>()(
  "suco/linear/Linear",
) {
  static readonly layer = Layer.effect(
    Linear,
    Effect.gen(function* () {
      const { linear } = yield* AppConfig;
      const http = yield* HttpClient.HttpClient;

      const failed = (reason: string) => LinearRequestFailed.make({ reason });

      const send = Effect.fnUntraced(
        function* (key: Redacted.Redacted, body: Schema.JsonObject) {
          const response = yield* HttpClientRequest.post(linear.url).pipe(
            HttpClientRequest.setHeader("authorization", Redacted.value(key)),
            HttpClientRequest.bodyJson(body),
            Effect.flatMap(http.execute),
          );
          return yield* HttpIncomingMessage.schemaBodyJson(Reply)(
            response,
          ).pipe(
            Effect.mapError(() =>
              failed(
                `The answer is not GraphQL (HTTP ${String(response.status)})`,
              ),
            ),
          );
        },
        Effect.timeout(TIMEOUT),
        Effect.catchTag(["HttpClientError", "HttpBodyError"], (cause) =>
          failed(cause.message),
        ),
        Effect.catchTag("TimeoutError", () =>
          failed(`Linear did not answer in ${TIMEOUT}`),
        ),
      );

      return Linear.of({
        request: Effect.fnUntraced(function* (document, variables, data) {
          if (Option.isNone(linear.apiKey)) {
            return yield* LinearAccessDenied.make({
              reason: "Set LINEAR_API_KEY to a personal API key of Linear",
            });
          }
          const reply = yield* send(linear.apiKey.value, {
            query: document,
            variables,
          });
          const [error] = reply.errors ?? [];
          if (error !== undefined) {
            return yield* error.extensions?.code === "AUTHENTICATION_ERROR"
              ? LinearAccessDenied.make({ reason: error.message })
              : failed(error.message);
          }
          return yield* Schema.decodeUnknownEffect(data)(reply.data).pipe(
            Effect.mapError((cause) => failed(cause.message)),
          );
        }),
      });
    }),
  );
}
