// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, identity, Schedule, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientRequest,
} from "effect/http";

const Why = Schema.Struct({
  host: Schema.String,
  /** The HTTP status, if there was an answer. */
  status: Schema.optionalKey(Schema.Int),
  reason: Schema.String,
});
type Why = typeof Why.Type;

/** The service did not do it. */
export class RequestFailed extends Schema.TaggedError<RequestFailed>()(
  "RequestFailed",
  Why.fields,
) {}

/** Nobody knows if the service did it. Look there before you try again. */
export class RequestUncertain extends Schema.TaggedError<RequestUncertain>()(
  "RequestUncertain",
  Why.fields,
) {}

/** For the answer with its body, and for the waiting between tries. */
const TIMEOUT = "30 seconds";
/** In characters. A part of a longer answer could end inside a secret, and Suco hides only a whole one. */
const LONGEST = 2000;
/** What `fetch` says if it did not connect, so it sent nothing. */
const isNotSent = Schema.is(
  Schema.Struct({
    code: Schema.Literals(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]),
  }),
);

const makeSend = <E>(
  prepare: (http: HttpClient.HttpClient) => HttpClient.HttpClient,
  uncertain: (why: Why) => E,
) =>
  Effect.map(HttpClient.HttpClient, (http) => {
    const client = prepare(http);
    const failed = (why: Why): E | RequestFailed => RequestFailed.make(why);

    return Effect.fnUntraced(function* <A>(
      request: HttpClientRequest.HttpClientRequest,
      reply: Schema.Codec<A, string>,
    ) {
      // The rest of the address can have a key.
      const host = URL.parse(request.url)?.host ?? "no valid address";
      const { status, headers, text } = yield* client.execute(request).pipe(
        Effect.flatMap(({ status, headers, text }) =>
          Effect.map(text, (all) => ({ status, headers, text: all })),
        ),
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "manual",
        }),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.timeout(TIMEOUT),
        Effect.catchTags({
          TimeoutError: () =>
            Effect.fail(uncertain({ host, reason: `No answer in ${TIMEOUT}` })),
          HttpClientError: ({ reason: { _tag, cause } }) =>
            Effect.fail(
              _tag === "InvalidUrlError" || isNotSent(cause)
                ? failed({ host, reason: "No connection" })
                : uncertain({ host, reason: "The connection was lost" }),
            ),
        }),
      );
      if (status >= 200 && status < 300) {
        return yield* Schema.decodeEffect(reply)(text).pipe(
          Effect.mapError(({ message }) =>
            uncertain({
              host,
              status,
              reason: `Suco cannot read the answer: ${message}`,
            }),
          ),
        );
      }
      const wait = headers["retry-after"];
      const reason = [
        `HTTP ${String(status)}`,
        status < 400 && "it redirects, and Suco does not follow",
        wait !== undefined && `wait ${wait} before you try again`,
        text.length <= LONGEST && text.trim(),
      ]
        .filter(Boolean)
        .join(": ");
      return yield* Effect.fail(
        (status >= 400 && status < 500 ? failed : uncertain)({
          host,
          status,
          reason,
        }),
      );
    });
  });

/**
 * Make a function that sends a request which changes nothing, and reads the text of the answer. It
 * follows no redirect, so a key goes only to its own server, and tries again if the service is too
 * busy. Make it before you return the handler of an ability.
 */
export const makeRead = makeSend(
  HttpClient.retryTransient({
    retryOn: "response-only",
    times: 2,
    schedule: Schedule.spaced("1 second").pipe(
      Schedule.while(HttpClient.retryAfterAtMost("10 seconds")),
    ),
  }),
  (why) => RequestFailed.make(why),
);

/** The same for a request that can change something. It goes out one time only. */
export const makeWrite = makeSend(identity, ({ reason, ...why }) =>
  RequestUncertain.make({
    ...why,
    reason: `${reason}. It can have happened, so look there before you try again`,
  }),
);
