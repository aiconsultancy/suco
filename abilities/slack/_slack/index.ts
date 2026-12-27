// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Option, type Redacted, Schema, Stream } from "effect";
import { HttpClientRequest } from "effect/http";
import { makeRead, RequestFailed } from "suco/http";

const { Array, Literal, NullOr, optionalKey, String, Struct } = Schema;

const PLACE = "OAuth & Permissions in https://api.slack.com/apps";
export const BOT = `the Bot User OAuth Token (xoxb-…) of your own Slack app, from ${PLACE}`;
export const USER = `the User OAuth Token (xoxp-…) of your own Slack app, from ${PLACE}. With it, an agent sees what you see`;
/** What somebody can do, if the word of Slack does not say it. */
const HINTS: Readonly<Record<string, string>> = {
  not_in_channel:
    "The app is not in this channel. Somebody must write /invite and the name of the app there",
  channel_not_found:
    "There is no such channel, or it is private and the token cannot see it. For a private one, somebody must write /invite and the name of the app there",
  missing_scope: `Add this right to the app under ${PLACE}, and install the app again`,
  not_allowed_token_type: "This needs the other kind of token, xoxp- or xoxb-",
  invalid_auth: `The token is wrong. Copy it again, from ${PLACE}`,
};
/** Slack gives an error with the HTTP status 200. */
const Refused = Struct({
  ok: Literal(false),
  error: String,
  needed: optionalKey(String),
});
const isRefused = Schema.is(Refused);

/** Slack leaves out a value that is not there, or gives null. */
export const maybe = <S extends Schema.Top>(schema: S) =>
  schema.pipe(NullOr, optionalKey);
/** What each list has. With an empty text, there is no next page. */
export const PAGED = {
  response_metadata: maybe(Struct({ next_cursor: maybe(String) })),
};
export const nextOf = ({
  response_metadata: more,
}: Schema.Struct.Type<typeof PAGED>) => more?.next_cursor || null;

const Channel = Struct({ id: String, name: maybe(String) });
const Channels = Struct({ ...PAGED, channels: Array(Channel) });
const User = Struct({
  user: Struct({
    name: maybe(String),
    real_name: maybe(String),
    profile: maybe(Struct({ display_name: maybe(String) })),
  }),
});
/** Alone, or at the end of the link of a channel. */
const ID = /(?:^|\/)([CDG][A-Z\d]{6,})$/u;

/** One limit around all calls of an ability, because each one has only its own. */
export const inTime = Effect.timeoutOrElse({
  duration: "120 seconds",
  orElse: () =>
    RequestFailed.make({
      host: "slack.com",
      reason: "No answer in 120 seconds. Ask for a shorter time",
    }),
});

/** Make a function that gives the calls of the API for a token. */
export const makeSlack = Effect.gen(function* () {
  const address = yield* Config.String("SLACK_API_URL").pipe(
    Config.withDefault("https://slack.com/api"),
  );
  const base = address.replace(/\/+$/u, "");
  const refuse = (reason: string) =>
    RequestFailed.make({ host: URL.parse(base)?.host ?? base, reason });
  const read = yield* makeRead;

  return (token: Redacted.Redacted) => {
    /** A POST, so that no address has a private text. It changes nothing. */
    const ask = Effect.fnUntraced(function* <A>(
      method: string,
      reply: Schema.Codec<A, unknown>,
      params: Readonly<Record<string, string | number | undefined>> = {},
    ) {
      const answer = yield* read(
        HttpClientRequest.post(`${base}/${method}`).pipe(
          HttpClientRequest.bodyUrlParams(params),
          HttpClientRequest.bearerToken(token),
        ),
        Schema.fromJsonString(Schema.Union([Refused, reply])),
      );
      if (!isRefused(answer)) {
        return answer;
      }
      const { error, needed } = answer;
      return yield* refuse(
        [`${method}: ${error}`, needed, HINTS[error]]
          .filter(Boolean)
          .join(". "),
      );
    });

    /** The ID for the name, the ID or the link of a channel. A name must be there exactly one time. */
    const idOf = Effect.fnUntraced(function* (channel: string) {
      const [, id] = ID.exec(channel) ?? [];
      if (id !== undefined) {
        return id;
      }
      const name = channel.replace(/^#/u, "").toLowerCase();
      const all = yield* Stream.paginate("", (cursor) =>
        ask("conversations.list", Channels, {
          types: "public_channel,private_channel",
          exclude_archived: "true",
          limit: 999,
          cursor: cursor || undefined,
        }).pipe(
          Effect.map((page) => [
            page.channels.filter((one) => one.name === name),
            Option.fromNullishOr(nextOf(page)),
          ]),
        ),
      ).pipe(Stream.runCollect);
      const [found, ...others] = all;
      if (found === undefined) {
        return yield* refuse(
          `There is no channel ${name}, or the token cannot see it. For an archived one, give its link`,
        );
      }
      return others.length === 0
        ? found.id
        : yield* refuse(
            `More than one channel has the name ${name}. Give the ID of one: ${all.map(({ id }) => id).join(", ")}`,
          );
    });

    const nameOf = (id: string) =>
      (ID.test(id)
        ? ask("conversations.info", Struct({ channel: Channel }), {
            channel: id,
          }).pipe(Effect.map(({ channel }) => channel.name))
        : ask("users.info", User, { user: id }).pipe(
            Effect.map(
              ({ user }) =>
                user.profile?.display_name || user.real_name || user.name,
            ),
          )
      ).pipe(
        Effect.map((name) => [id, name || id] as const),
        // Such as somebody of another company, or a token without this right.
        Effect.orElseSucceed(() => [id, id] as const),
      );
    /** The names of people and channels, by their ID. */
    const namesOf = (ids: Iterable<string>) =>
      Effect.forEach(new Set(ids), nameOf, { concurrency: 5 }).pipe(
        Effect.map((names) => new Map(names)),
      );

    return { ask, idOf, namesOf, refuse };
  };
});
