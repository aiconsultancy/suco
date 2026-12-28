// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Option, Schedule, Schema } from "effect";
import type { Digest, Mac } from "effect/crypto";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import {
  conditional,
  failed,
  type ObjectRequest,
  type ObjectStore,
} from "./object.ts";
import { signedHeaders } from "./signature.ts";

const Region = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  Schema.isMaxLength(63),
);
const Endpoint = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[^/\s?#@\\]+(?:\/[^\s?#\\]*)?$/iu),
  Schema.makeFilter((value) => URL.canParse(value)),
);

const endpointOf = (name: string) =>
  Config.schema(Endpoint, name).pipe(
    Config.option,
    Effect.mapError(() =>
      failed(
        `${name} must be an HTTP or HTTPS base URL without credentials, query or fragment`,
      ),
    ),
  );

const settings = Config.all({
  id: Config.String("AWS_ACCESS_KEY_ID"),
  secret: Config.Redacted("AWS_SECRET_ACCESS_KEY"),
  session: Config.Redacted("AWS_SESSION_TOKEN").pipe(Config.option),
  region: Config.schema(Region, "AWS_REGION"),
});

/** Where the objects of a bucket are, without the last `/`. */
const placeOf = (
  bucket: string,
  region: string,
  endpoint: Option.Option<string>,
) => {
  const amazon = `s3.${region}.amazonaws.com`;
  if (Option.isSome(endpoint)) {
    const { origin, pathname } = new URL(endpoint.value);
    return `${origin}${pathname.replace(/\/+$/u, "")}/${bucket}`;
  }
  // The certificate of AWS is not for a name with more dots.
  return bucket.includes(".")
    ? `https://${amazon}/${bucket}`
    : `https://${bucket}.${amazon}`;
};

/** Make a function that sends requests to a bucket, and retries only reads. */
export const makeBucket = Effect.fnUntraced(function* (
  address: string,
  bucket: string,
) {
  const http = yield* HttpClient.HttpClient;
  const crypto = yield* Effect.context<Digest.Digest | Mac.Mac>();
  const signer = yield* settings.pipe(
    Effect.mapError(() =>
      failed(
        `${address} needs AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and a valid AWS_REGION.`,
      ),
    ),
  );
  const specific = yield* endpointOf("AWS_ENDPOINT_URL_S3");
  const endpoint = Option.isSome(specific)
    ? specific
    : yield* endpointOf("AWS_ENDPOINT_URL");
  const place = placeOf(bucket, signer.region, endpoint);

  const sendOnce = Effect.fnUntraced(
    function* ({ method, key, conditions = {}, body = "" }: ObjectRequest) {
      const path = key.split("/").map(encodeURIComponent).join("/");
      const url = new URL(`${place}/${path}`);
      const request = { method, url, headers: conditions, body };
      const signed = HttpClientRequest.make(method)(url).pipe(
        HttpClientRequest.setHeaders(
          yield* signedHeaders(signer, request).pipe(
            Effect.provideContext(crypto),
          ),
        ),
        // R2 gives another ETag for an answer that it compresses.
        HttpClientRequest.setHeader("accept-encoding", "identity"),
      );
      const response = yield* http.execute(
        method === "PUT"
          ? HttpClientRequest.bodyText(signed, body, "application/json")
          : signed,
      );
      const { status, headers } = response;
      return { status, etag: headers["etag"], text: yield* response.text };
    },
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    // Bun can replay a PUT on a reused connection if the answer is lost.
    // A 412 on that replay would make optimisticSlot apply the change twice.
    Effect.provideService(FetchHttpClient.RequestInit, {
      redirect: "manual",
      keepalive: false,
    }),
    Effect.timeout("10 seconds"),
    // Its own message can have the address of the request.
    Effect.mapError(() =>
      failed(`${address}: no connection, or no answer`, true),
    ),
  );

  const send = Effect.fnUntraced(
    function* (request: ObjectRequest) {
      const answer = yield* sendOnce(request);
      const { status, text } = answer;
      // The rest of an error can have the ID of the key, and what it signed.
      const code =
        status >= 400 ? (/<Code>(\w+)<\/Code>/u.exec(text)?.[1] ?? "") : "";
      const reason = `${address}: HTTP ${String(status)} ${code} for a ${request.method} of ${request.key}`;
      const isLost = status >= 500 || status === 408 || status === 429;
      return isLost || code === "NoSuchBucket"
        ? yield* failed(reason, isLost)
        : { ...answer, reason };
    },
    (effect, request) =>
      request.method === "PUT"
        ? effect
        : effect.pipe(
            Effect.retry({
              while: ({ isLost }) => isLost,
              times: 3,
              schedule: Schedule.exponential("200 millis").pipe(
                Schedule.jittered,
              ),
            }),
          ),
  );
  const get: ObjectStore["get"] = Effect.fnUntraced(function* (key: string) {
    const { status, etag, text, reason } = yield* send({ method: "GET", key });
    if (status === 404) {
      return "missing" as const;
    }
    // S3 can hide absence from a reader without list permission.
    if (status === 403) {
      return "hidden" as const;
    }
    return status === 200 && etag !== undefined
      ? { text, etag }
      : yield* failed(reason);
  });
  const put: ObjectStore["put"] = Effect.fnUntraced(function* (
    key: string,
    body: string,
    expected: string | undefined,
    probe: boolean,
  ) {
    const { status, reason } = yield* send({
      method: "PUT",
      key,
      body,
      conditions: conditional(expected),
    });
    if (status >= 200 && status < 300) {
      return "stored" as const;
    }
    // Only a failed precondition proves that the service enforced a probe.
    if (
      status === 412 ||
      (!probe && (status === 409 || (status === 404 && expected !== undefined)))
    ) {
      return "conflict" as const;
    }
    return yield* failed(reason);
  });
  return { get, put };
});
