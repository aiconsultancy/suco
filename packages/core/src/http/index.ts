// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { ByteSize, Effect, identity, Schedule, Schema, Stream } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  type HttpClientRequest,
  type HttpClientResponse,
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
const LONGEST = 10_000;
/** The same for HTML, because a page for people says little to an agent. */
const LONGEST_PAGE = 2000;
/** What `fetch` says if it did not connect, so it sent nothing. */
const isNotSent = Schema.is(
  Schema.Struct({
    code: Schema.Literals(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]),
  }),
);

/** Of an answer. A server can send without an end. */
const MOST = ByteSize.megabytes(10);
class TooLarge extends Schema.TaggedError<TooLarge>()("TooLarge", {}) {}

const textOf = ({ stream }: HttpClientResponse.HttpClientResponse) =>
  stream.pipe(
    Stream.limitBytes<HttpClientError.HttpClientError | TooLarge, never>(
      MOST,
      () => Stream.fail(TooLarge.make()),
    ),
    Stream.decodeText,
    Stream.mkString,
    Effect.catchReason("HttpClientError", "EmptyBodyError", () =>
      Effect.succeed(""),
    ),
  );

const makeSend = <E>(
  prepare: (http: HttpClient.HttpClient) => HttpClient.HttpClient,
  uncertain: (why: Why) => E,
  options: RequestInit = {},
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
        Effect.flatMap((response) =>
          textOf(response).pipe(
            Effect.map((text) => ({
              status: response.status,
              headers: response.headers,
              text,
            })),
          ),
        ),
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "manual",
          ...options,
        }),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.timeout(TIMEOUT),
        Effect.catchTags({
          TimeoutError: () =>
            Effect.fail(uncertain({ host, reason: `No answer in ${TIMEOUT}` })),
          TooLarge: () =>
            Effect.fail(
              uncertain({ host, reason: "The answer is larger than 10 MB" }),
            ),
          HttpClientError: ({ reason: { _tag, cause } }) =>
            Effect.fail(
              _tag === "InvalidUrlError" ||
                _tag === "EncodeError" ||
                isNotSent(cause)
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
        text.length <=
          (text.trimStart().startsWith("<") ? LONGEST_PAGE : LONGEST) &&
          text.trim(),
      ]
        .filter(Boolean)
        .join(": ");
      // A server in between gives 408 also if the service is at work.
      const isRefused = status >= 400 && status < 500 && status !== 408;
      return yield* Effect.fail(
        (isRefused ? failed : uncertain)({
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
export const makeWrite = makeSend(
  identity,
  ({ reason, ...why }) =>
    RequestUncertain.make({
      ...why,
      reason: `${reason}. It can have happened, so look there before you try again`,
    }),
  // If a connection that was used before ends without an answer, Bun sends a PUT or a DELETE again.
  { keepalive: false },
);
