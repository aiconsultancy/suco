// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { domainToASCII } from "node:url";
import { Config, Effect, Option, type Redacted, Schema, Stream } from "effect";
import { HttpClientRequest } from "effect/http";
import {
  makeRead,
  makeWrite,
  RequestFailed,
  RequestUncertain,
} from "suco/http";

export const CLOUDFLARE_SECRETS = {
  CLOUDFLARE_API_TOKEN:
    "an API token of Cloudflare, from My Profile > API Tokens",
};

/** With one of the others it is an address, and `domainToASCII` would leave out the rest without a word. */
const NAME = /^[^\s/?#%:\\]+$/u;
export const Name = Schema.String.check(Schema.isPattern(NAME)).annotate({
  description: "The whole name, such as www.example.com",
});
export const ZoneName = Name.annotate({
  description: "The domain, such as example.com",
});
export const RecordId = Schema.String.check(Schema.isPattern(/^\w{1,64}$/u));
export const DnsRecord = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  name: Schema.String,
  content: Schema.String,
  ttl: Schema.Int.annotate({ description: "In seconds. 1 is automatic" }),
  proxied: Schema.optionalKey(Schema.Boolean),
  priority: Schema.Int.pipe(Schema.NullOr, Schema.optionalKey),
  comment: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
});

/** As Cloudflare writes it: in small letters, in Punycode, and without a dot at the end. */
export const nameOf = (text: string) =>
  ((NAME.test(text) && domainToASCII(text)) || text).replace(/\.$/u, "");

const Zone = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.optionalKey(Schema.String),
  paused: Schema.optionalKey(Schema.Boolean),
  name_servers: Schema.Array(Schema.String),
});
/** The answer to a `DELETE` has none of these. The errors come first, because they say why. */
const COMMON = {
  errors: Schema.Struct({ message: Schema.String })
    .pipe(Schema.Array)
    .check(
      Schema.makeFilter(
        (all) =>
          all.length === 0 || all.map(({ message }) => message).join("; "),
      ),
    )
    .pipe(Schema.optionalKey),
  success: Schema.optionalKey(Schema.Literal(true)),
};

/** Make a function that gives the calls of the API for a token. */
export const makeCloudflare = Effect.gen(function* () {
  const address = yield* Config.String("CLOUDFLARE_API_URL").pipe(
    Config.withDefault("https://api.cloudflare.com/client/v4"),
  );
  const host = URL.parse(address)?.host ?? address;
  const read = yield* makeRead;
  const write = yield* makeWrite;
  const failed = (reason: string) => RequestFailed.make({ host, reason });

  return (token: Redacted.Redacted) => {
    const complete = (request: HttpClientRequest.HttpClientRequest) =>
      request.pipe(
        HttpClientRequest.prependUrl(address.replace(/\/+$/u, "")),
        HttpClientRequest.bearerToken(token),
      );
    const replyOf = <A>(result: Schema.Codec<A, unknown>) =>
      Schema.fromJsonString(Schema.Struct({ ...COMMON, result }));

    const list = <A>(
      path: string,
      item: Schema.Codec<A, unknown>,
      filter: Readonly<Record<string, string | undefined>> = {},
    ) => {
      const Page = Schema.fromJsonString(
        Schema.Struct({
          ...COMMON,
          result: Schema.Array(item),
          result_info: Schema.Struct({ total_pages: Schema.Int }),
        }),
      );
      return Stream.paginate(1, (page) =>
        read(
          HttpClientRequest.get(path, {
            urlParams: { ...filter, page, per_page: 50 },
          }).pipe(complete),
          Page,
        ).pipe(
          Effect.map(({ result, result_info }) => [
            result,
            page < result_info.total_pages
              ? Option.some(page + 1)
              : Option.none(),
          ]),
        ),
      );
    };

    return {
      failed,
      uncertain: (reason: string) => RequestUncertain.make({ host, reason }),
      list,
      zones: list("/zones", Zone),
      get: <A>(path: string, result: Schema.Codec<A, unknown>) =>
        read(complete(HttpClientRequest.get(path)), replyOf(result)).pipe(
          Effect.map((reply) => reply.result),
        ),
      change: <A>(
        request: HttpClientRequest.HttpClientRequest,
        result: Schema.Codec<A, unknown>,
      ) =>
        write(complete(request), replyOf(result)).pipe(
          Effect.map((reply) => reply.result),
        ),
      /** Where the zone is in the API, and if a name belongs to it. */
      find: Effect.fnUntraced(function* (zone: string) {
        const name = nameOf(zone);
        const [found, ...others] = yield* list("/zones", Zone, { name }).pipe(
          Stream.filter((one) => one.name === name),
          Stream.runCollect,
        );
        if (found === undefined || others.length > 0) {
          return yield* failed(
            `The token can see ${found ? "more than one zone" : "no zone"} with the name ${zone}`,
          );
        }
        return {
          path: `/zones/${found.id}`,
          has: (one: string) => one === name || one.endsWith(`.${name}`),
        };
      }),
    };
  };
});
