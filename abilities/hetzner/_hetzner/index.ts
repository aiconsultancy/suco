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

export const HETZNER_SECRETS = {
  HETZNER_API_TOKEN:
    "an API token of a Hetzner Cloud project, from Security > API tokens",
};

const Labels = Schema.Record(Schema.String, Schema.String);
const Price = Schema.Struct({ net: Schema.String, gross: Schema.String });
const Address = Schema.NullOr(Schema.Struct({ ip: Schema.String }));
const Raw = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  status: Schema.String,
  public_net: Schema.Struct({ ipv4: Address, ipv6: Address }),
  server_type: Schema.Struct({
    name: Schema.String,
    prices: Schema.Array(
      Schema.Struct({ location: Schema.String, price_monthly: Price }),
    ),
  }),
  location: Schema.Struct({ name: Schema.String }),
  labels: Labels,
});
const Action = Schema.Struct({
  id: Schema.Int,
  status: Schema.Literals(["running", "success", "error"]),
  error: Schema.Struct({ message: Schema.String }).pipe(
    Schema.NullOr,
    Schema.optionalKey,
  ),
});
const One = Schema.fromJsonString(Schema.Struct({ server: Raw }));
const Many = Schema.fromJsonString(
  Schema.Struct({
    servers: Schema.Array(Raw),
    meta: Schema.Struct({
      pagination: Schema.Struct({ next_page: Schema.NullOr(Schema.Int) }),
    }),
  }),
);
const Created = Schema.fromJsonString(
  Schema.Struct({
    server: Raw,
    action: Action,
    next_actions: Schema.Array(Action),
  }),
);
const Done = Schema.fromJsonString(Schema.Struct({ action: Action }));

export const Server = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  status: Schema.String,
  serverType: Schema.String,
  location: Schema.String,
  ipv4: Schema.NullOr(Schema.String),
  ipv6: Schema.NullOr(Schema.String),
  labels: Labels,
  priceMonthly: Schema.NullOr(Price).annotate({
    description:
      "Net and gross price each month, in the currency of the project",
  }),
});
export const serverOf = (raw: typeof Raw.Type): typeof Server.Type => ({
  id: raw.id,
  name: raw.name,
  status: raw.status,
  serverType: raw.server_type.name,
  location: raw.location.name,
  ipv4: raw.public_net.ipv4?.ip ?? null,
  ipv6: raw.public_net.ipv6?.ip ?? null,
  labels: raw.labels,
  priceMonthly:
    raw.server_type.prices.find(
      ({ location }) => location === raw.location.name,
    )?.price_monthly ?? null,
});

const EACH_SECOND = Schedule.spaced("1 second");

/** Make a function that gives the calls of the API for a token. */
export const makeHetzner = Effect.gen(function* () {
  const address = yield* Config.String("HETZNER_API_URL").pipe(
    Config.withDefault("https://api.hetzner.cloud/v1"),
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
        reason: `${accepted}, but Suco did not see the end: ${reason}. Look with read-hetzner-servers before you try again`,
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
    const server = (id: number) =>
      Effect.map(get(`/servers/${String(id)}`, One), (reply) => reply.server);

    return {
      failed,
      inTime,
      after,
      server,
      list: (filter: { readonly name?: string } = {}) =>
        Stream.paginate(1, (page) =>
          Effect.map(
            get("/servers", Many, { ...filter, page, per_page: 50 }),
            ({ servers, meta }) => [
              servers,
              Option.fromNullOr(meta.pagination.next_page),
            ],
          ),
        ),
      create: (body: object) =>
        write(
          HttpClientRequest.post("/servers").pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
            complete,
          ),
          Created,
        ),
      remove: (id: number) =>
        write(
          complete(HttpClientRequest.delete(`/servers/${String(id)}`)),
          Done,
        ),
      ready: (id: number) =>
        Effect.repeat(server(id), {
          until: ({ status }) => status !== "initializing",
          schedule: EACH_SECOND,
        }),
      gone: (id: number) =>
        Effect.repeat(server(id), EACH_SECOND).pipe(
          Effect.catchIf(
            ({ status }) => status === 404,
            () => Effect.void,
          ),
        ),
      done: (id: number) =>
        get(`/servers/actions/${String(id)}`, Done).pipe(
          Effect.repeat({
            until: ({ action }) => action.status !== "running",
            schedule: EACH_SECOND,
          }),
          Effect.filterOrFail(
            ({ action }) => action.status === "success",
            ({ action }) =>
              failed(action.error?.message ?? "Hetzner gives no reason"),
          ),
        ),
    };
  };
});
