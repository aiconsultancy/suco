// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Context, Effect, Layer, Redacted, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
} from "effect/http";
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
    key: Redacted.Redacted,
    document: string,
    variables: Schema.JsonObject,
    data: Schema.Codec<A, I>,
  ) => Effect.Effect<A, LinearAccessDenied | LinearRequestFailed>;
}

/** The GraphQL API of Linear. The key says which workspace it is. */
export class Linear extends Context.Service<Linear, LinearContract>()(
  "suco/providers/linear/client/service/Linear",
) {
  static readonly layer = Layer.effect(
    Linear,
    Effect.gen(function* () {
      const url = yield* Config.String("LINEAR_API_URL").pipe(
        Config.withDefault("https://api.linear.app/graphql"),
      );
      const http = yield* HttpClient.HttpClient;

      const failed = (reason: string) => LinearRequestFailed.make({ reason });

      const send = Effect.fnUntraced(
        function* (key: Redacted.Redacted, body: Schema.JsonObject) {
          const response = yield* HttpClientRequest.post(url).pipe(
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
        request: Effect.fnUntraced(function* (key, document, variables, data) {
          const reply = yield* send(key, { query: document, variables });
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
