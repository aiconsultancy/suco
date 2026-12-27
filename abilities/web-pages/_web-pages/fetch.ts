// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { ByteSize, Effect, Option, Schema, Stream } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
} from "effect/http";
import { RequestFailed } from "suco/http";
import { toMarkdown } from "./html.ts";

/** Of the answer after it is unpacked. */
const MOST = ByteSize.megabytes(5);
const TIMEOUT = "30 seconds";
const MOST_REDIRECTS = 10;
const TEXT =
  /^$|^text\/|[+/](?:x-)?(?:javascript|json|ndjson|sh|toml|xml|yaml)\b/u;
const CHARSET = /charset\s*=\s*["']?\s*([\w-]+)/iu;
const CHARSET_IN_TEXT =
  /(?:<meta\b[^>]*?charset|^<\?xml\b[^>]*?encoding)\s*=\s*["']?\s*([\w-]+)/iu;

/** A user or a password has an "@" before the path. */
const ADDRESS = /^https?:\/\/[^\s/?#@\\]+(?:[/?#]\S*)?$/iu;
export const WebUrl = Schema.String.annotate({
  description: "With http or https, and without a user or a password",
}).check(Schema.isMaxLength(2048), Schema.isPattern(ADDRESS));

/** On this computer or in a network that is not public. `URL` writes each of them in this form. */
const isPrivate = (address: string) =>
  /^(?:(?:.+\.)?(?:internal|local|localhost)\.?|(?:0|10|127|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.[\d.]+|\[(?:::|f[cd]|fe[89ab]).*)$/u.test(
    URL.parse(address)?.hostname ?? "",
  );

export const failed = (address: string, reason: string, status?: number) =>
  RequestFailed.make({
    host: URL.parse(address)?.host ?? "",
    ...(status === undefined ? {} : { status }),
    reason,
  });

const REFUSED =
  "Suco goes only to http and https addresses without a user or a password, and from a public one only to a public one. A website sent it to";
const check = (url: string, start: string) => {
  const { protocol, host, pathname } = URL.parse(url) ?? {};
  const place = `${protocol}//${host}${pathname}`.slice(0, 200);
  return ADDRESS.test(url) && (isPrivate(start) || !isPrivate(url))
    ? Effect.void
    : Effect.fail(failed(url, `${REFUSED} ${place}`));
};

const textOf = (bytes: Uint8Array, type: string) => {
  const start = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const name = (CHARSET.exec(type) ?? CHARSET_IN_TEXT.exec(start))?.[1];
  return Option.liftThrowable(() => new TextDecoder(name))().pipe(
    Option.getOrElse(() => new TextDecoder()),
    (decoder) => decoder.decode(bytes),
  );
};

/** Make a function that gets a text from a public address. It follows redirects and sends no cookie. */
export const makeGetText = Effect.map(HttpClient.HttpClient, (http) =>
  Effect.fnUntraced(
    /** `start` is what the caller gave, if a page gave the address. */
    function* (address: string, accept: string, start = address) {
      const client = http.pipe(
        // Before each request, so also after a redirect.
        HttpClient.transform((answer, { url }) =>
          Effect.andThen(check(url, start), answer),
        ),
        HttpClient.followRedirects(MOST_REDIRECTS),
        HttpClient.withScope,
      );
      const { url, status, headers, stream } = yield* client.execute(
        HttpClientRequest.get(address, {
          headers: { accept, "user-agent": "suco-web-pages/1" },
        }),
      );
      const type = (headers["content-type"] ?? "").toLowerCase();
      if (!TEXT.test(type)) {
        return yield* failed(
          url,
          `Suco reads only text here, and this is ${type}`,
          status,
        );
      }
      const bytes = yield* stream.pipe(
        Stream.limitBytes<
          HttpClientError.HttpClientError | RequestFailed,
          never
        >(MOST, () =>
          Stream.fail(failed(url, "The answer is larger than 5 MB")),
        ),
        Stream.runCollect,
        Effect.map((chunks) => Buffer.concat(chunks)),
        Effect.catchReason("HttpClientError", "EmptyBodyError", () =>
          Effect.succeed(Buffer.of()),
        ),
      );
      const text = textOf(bytes, type);
      const isHtml = type.includes("html");
      if (status < 200 || status >= 300) {
        const page = isHtml ? toMarkdown(text, url) : { title: "", text };
        const said =
          status < 400
            ? `it redirects to no address, or more than ${String(MOST_REDIRECTS)} times`
            : `${page.title}\n${page.text}`.trim().slice(0, 500);
        return yield* failed(url, `HTTP ${String(status)}: ${said}`, status);
      }
      return { url, text, isHtml };
    },
    Effect.scoped,
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    (effect, address) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: TIMEOUT,
          orElse: () => Effect.fail(failed(address, `No answer in ${TIMEOUT}`)),
        }),
        Effect.catchTag("HttpClientError", ({ message, reason: { cause } }) =>
          Effect.fail(
            failed(address, cause instanceof Error ? cause.message : message),
          ),
        ),
      ),
  ),
);
