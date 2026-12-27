// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import {
  Config,
  Effect,
  Option,
  type Redacted,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { HttpClientRequest } from "effect/http";
import {
  makeRead,
  makeWrite,
  RequestFailed,
  RequestUncertain,
} from "suco/http";

export const DIGITALOCEAN_SECRETS = {
  DIGITALOCEAN_API_TOKEN:
    "an API token of DigitalOcean, from API > Tokens in the control panel",
};

const Address = Schema.Struct({
  ip_address: Schema.String,
  type: Schema.String,
});
const Raw = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  status: Schema.String,
  size_slug: Schema.String,
  size: Schema.Struct({
    price_monthly: Schema.Number.pipe(Schema.NullOr, Schema.optionalKey),
  }),
  region: Schema.Struct({ slug: Schema.String }),
  networks: Schema.Struct({
    v4: Schema.Array(Address),
    v6: Schema.Array(Address),
  }),
  tags: Schema.Array(Schema.String),
});
const Links = Schema.Struct({
  pages: Schema.optionalKey(
    Schema.Struct({
      next: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
    }),
  ),
});
const One = Schema.fromJsonString(Schema.Struct({ droplet: Raw }));
const Many = Schema.fromJsonString(
  Schema.Struct({
    droplets: Schema.Array(Raw),
    links: Schema.optionalKey(Links),
  }),
);
const Created = Schema.fromJsonString(
  Schema.Struct({
    droplet: Raw,
    links: Schema.Struct({
      actions: Schema.Array(Schema.Struct({ id: Schema.Int })),
    }),
  }),
);
const Done = Schema.fromJsonString(
  Schema.Struct({
    action: Schema.Struct({
      status: Schema.Literals(["in-progress", "completed", "errored"]),
    }),
  }),
);

export const Droplet = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  status: Schema.String,
  size: Schema.String,
  region: Schema.String,
  ipv4: Schema.NullOr(Schema.String),
  ipv6: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  priceMonthly: Schema.NullOr(Schema.Number).annotate({
    description: "In US dollars",
  }),
});
const publicOf = (all: ReadonlyArray<typeof Address.Type>) =>
  all.find(({ type }) => type === "public")?.ip_address ?? null;
export const dropletOf = (raw: typeof Raw.Type): typeof Droplet.Type => ({
  id: raw.id,
  name: raw.name,
  status: raw.status,
  size: raw.size_slug,
  region: raw.region.slug,
  ipv4: publicOf(raw.networks.v4),
  ipv6: publicOf(raw.networks.v6),
  tags: raw.tags,
  priceMonthly: raw.size.price_monthly ?? null,
});

const EACH_SECOND = Schedule.spaced("1 second");

/** Make a function that gives the calls of the API for a token. */
export const makeDigitalOcean = Effect.gen(function* () {
  const address = yield* Config.String("DIGITALOCEAN_API_URL").pipe(
    Config.withDefault("https://api.digitalocean.com/v2"),
  );
  const host = URL.parse(address)?.host ?? address;
  const read = yield* makeRead;
  const write = yield* makeWrite;
  const failed = (reason: string) => RequestFailed.make({ host, reason });

  const inTime =
    (seconds: number) =>
    <A, R>(wait: Effect.Effect<A, RequestFailed, R>) =>
      Effect.timeoutOrElse(wait, {
        duration: `${seconds} seconds`,
        orElse: () =>
          Effect.fail(failed(`${String(seconds)} seconds were not enough`)),
      });
  /** An error after a change was accepted cannot say that nothing happened. */
  const after = (accepted: string) =>
    Effect.mapError(({ reason }: RequestFailed) =>
      RequestUncertain.make({
        host,
        reason: `${accepted}, but Suco did not see the end: ${reason}. Look with read-digitalocean-droplets before you try again`,
      }),
    );

  return (token: Redacted.Redacted) => {
    const complete = (request: HttpClientRequest.HttpClientRequest) =>
      request.pipe(
        HttpClientRequest.prependUrl(address.replace(/\/+$/u, "")),
        HttpClientRequest.bearerToken(token),
      );
    const get = <A>(
      path: string,
      reply: Schema.Codec<A, string>,
      urlParams = {},
    ) => read(complete(HttpClientRequest.get(path, { urlParams })), reply);
    const droplet = (id: number) =>
      Effect.map(get(`/droplets/${String(id)}`, One), (reply) => reply.droplet);

    return {
      failed,
      inTime,
      after,
      droplet,
      list: (filter: { readonly name?: string } = {}) =>
        Stream.paginate(1, (page) =>
          Effect.map(
            get("/droplets", Many, { ...filter, page, per_page: 200 }),
            ({ droplets, links }) => [
              droplets,
              links?.pages?.next ? Option.some(page + 1) : Option.none(),
            ],
          ),
        ),
      create: (body: object) =>
        write(
          HttpClientRequest.post("/droplets").pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
            complete,
          ),
          Created,
        ),
      remove: (id: number) =>
        write(
          complete(HttpClientRequest.delete(`/droplets/${String(id)}`)),
          Schema.String,
        ),
      ready: (id: number) =>
        Effect.repeat(droplet(id), {
          until: ({ status }) => status !== "new",
          schedule: EACH_SECOND,
        }),
      gone: (id: number) =>
        Effect.repeat(droplet(id), EACH_SECOND).pipe(
          Effect.catchIf(
            ({ status }) => status === 404,
            () => Effect.void,
          ),
        ),
      done: (id: number, action: number) =>
        get(`/droplets/${String(id)}/actions/${String(action)}`, Done).pipe(
          Effect.repeat({
            until: ({ action: { status } }) => status !== "in-progress",
            schedule: EACH_SECOND,
          }),
          Effect.filterOrFail(
            ({ action: { status } }) => status === "completed",
            () => failed("DigitalOcean could not do it, and gives no reason"),
          ),
        ),
    };
  };
});
