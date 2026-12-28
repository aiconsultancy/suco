// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import {
  conditional,
  failed,
  type ObjectRequest,
  type ObjectStore,
} from "./object.ts";

const VERSION = "2023-11-03";

// Only accept SAS fields, never operation parameters such as api-version or comp.
const Sas = Schema.String.check(
  Schema.isPattern(/^\??s[a-z]+=[^&?#\s]+(?:&s[a-z]+=[^&?#\s]+)*$/u),
  Schema.makeFilter((value) => {
    const params = new URLSearchParams(value);
    return (
      params.has("sv") &&
      params.get("sr") === "c" &&
      params.has("sig") &&
      !params.has("snapshot") &&
      new Set(params.keys()).size === params.size
    );
  }),
);

export const makeAzure = Effect.fnUntraced(function* (
  address: string,
  account: string,
  container: string,
) {
  const http = yield* HttpClient.HttpClient;
  const invalid = failed(
    `${address} needs a container SAS in AZURE_STORAGE_SAS_TOKEN`,
  );
  const token = yield* Config.Redacted("AZURE_STORAGE_SAS_TOKEN").pipe(
    Effect.mapError(() => invalid),
  );
  if (!token.pipe(Redacted.value, Schema.is(Sas))) {
    return yield* invalid;
  }
  const place = `https://${account}.blob.core.windows.net/${container}`;

  const sendOnce = Effect.fnUntraced(
    function* ({ method, key, conditions = {}, body = "" }: ObjectRequest) {
      const path = key.split("/").map(encodeURIComponent).join("/");
      const query = Redacted.value(token).replace(/^\?/u, "");
      const request = HttpClientRequest.make(method)(
        `${place}/${path}?api-version=${VERSION}&${query}`,
      ).pipe(
        HttpClientRequest.setHeaders({
          ...conditions,
          "x-ms-version": VERSION,
        }),
      );
      const response = yield* http.execute(
        method === "GET"
          ? request
          : request.pipe(
              HttpClientRequest.setHeader("x-ms-blob-type", "BlockBlob"),
              HttpClientRequest.bodyText(body, "application/json"),
            ),
      );
      const { status, headers } = response;
      return {
        status,
        code: headers["x-ms-error-code"],
        etag: headers["etag"],
        text: yield* response.text,
      };
    },
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    // Never forward a SAS or let Bun replay a PUT after a lost reply.
    Effect.provideService(FetchHttpClient.RequestInit, {
      redirect: "manual",
      keepalive: false,
    }),
    Effect.timeout("10 seconds"),
    Effect.mapError(() =>
      failed(`${address}: no connection, or no answer`, true),
    ),
  );

  const send = Effect.fnUntraced(function* (request: ObjectRequest) {
    const { status, code, etag, text } = yield* sendOnce(request);
    const reason = `${address}: HTTP ${String(status)} for a ${request.method} of ${request.key}`;
    if (status === 404 && code === "ContainerNotFound") {
      return yield* failed(`${reason}: ContainerNotFound`);
    }
    if (status >= 500 || [408, 429].includes(status)) {
      return yield* failed(reason, true);
    }
    return { status, code, etag, text, reason };
  });
  const get: ObjectStore["get"] = Effect.fnUntraced(function* (key: string) {
    const { status, code, etag, text, reason } = yield* send({
      method: "GET",
      key,
    });
    if (status === 404 && code === "BlobNotFound") {
      return "missing" as const;
    }
    return status === 200 && etag !== undefined
      ? { text, etag }
      : yield* failed(reason);
  });
  const put: ObjectStore["put"] = Effect.fnUntraced(function* (
    key: string,
    body: string,
    expected: string | undefined,
  ) {
    const { status, code, reason } = yield* send({
      method: "PUT",
      key,
      body,
      conditions: conditional(expected),
    });
    if (status === 201) {
      return "stored" as const;
    }
    if (
      (status === 412 && code === "ConditionNotMet") ||
      (status === 409 && code === "BlobAlreadyExists" && expected === undefined)
    ) {
      return "conflict" as const;
    }
    return yield* failed(reason);
  });
  return { get, put };
});
