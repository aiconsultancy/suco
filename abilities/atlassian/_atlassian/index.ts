// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Option, Redacted, Schema, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { HttpClientRequest } from "effect/http";
import { SecretMissing } from "suco";
import {
  makeRead,
  makeWrite,
  RequestFailed,
  RequestUncertain,
} from "suco/http";

const { NullOr, optionalKey, String, Struct } = Schema;

/** What each contract needs. */
export const ATLASSIAN = {
  errors: [SecretMissing, RequestFailed],
  secrets: { ATLASSIAN_API_TOKEN: "an API token from id.atlassian.com" },
} as const;

export const Limit = optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).annotate({
    description: "Default: 25",
  }),
);

/** Nothing has changed. */
export class JiraConflict extends Schema.TaggedError<JiraConflict>()(
  "JiraConflict",
  { reason: String },
) {}

export const Key = String.check(
  Schema.isPattern(/^[A-Z][A-Z0-9_]*-\d+$/u),
).annotate({ description: "Such as ENG-42" });

/** In these, Markdown can be an example. */
const BLOCK = /\{(code|noformat)\b[^}]*\}.*?\{\1\}/gsu;
/** Version 2 of the API takes and gives this format. Version 3 has only a tree of JSON. */
export const WikiText = Schema.NonEmptyString.annotate({
  description:
    "In the wiki format of Jira, and not Markdown: h2. Title, *bold*, {{a path}}, {code:python}…{code}, [text|https://example.com], and * or # for a list. [~accountid:…] tells that person",
}).check(
  Schema.makeFilter(
    (text) =>
      !/^```|\]\(https?:/mu.test(text.replaceAll(BLOCK, "")) ||
      "This is Markdown. Jira needs {code}…{code} and [text|https://example.com]",
  ),
);

export const Issue = Struct({
  key: String,
  summary: String,
  status: String,
  assignee: NullOr(String),
  url: String,
});
/** What an `Issue` has in the answer of Jira. */
export const FIELDS = "summary,status,assignee";
export const Fields = Struct({
  summary: String,
  status: Struct({ name: String }),
  assignee: optionalKey(NullOr(Struct({ displayName: String }))),
});
const Page = Struct({
  issues: Schema.Array(Struct({ key: String, fields: Fields })),
  nextPageToken: optionalKey(NullOr(String)),
  isLast: optionalKey(Schema.Boolean),
});
/** Jira can leave out `isLast`. Then the last page is the one without a token for the next. */
const isEnd = ({ isLast, nextPageToken }: typeof Page.Type) =>
  isLast ?? !nextPageToken;
/** With `http`, others could read the token on its way. */
const ADDRESS =
  /^https:\/\/|^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/iu;

/** Make a function that signs in to a product, and gives the calls of its API. */
const makeConnect = (product: string, user: string) =>
  Effect.gen(function* () {
    const setting = (name: string) =>
      Config.String(name).pipe(Config.withDefault(""));
    const site = (yield* setting("ATLASSIAN_URL")).replace(/\/+$/u, "");
    const email = yield* setting("ATLASSIAN_EMAIL");
    const cloudId = yield* setting("ATLASSIAN_CLOUD_ID");
    const read = yield* makeRead;
    const write = yield* makeWrite;

    return Effect.fnUntraced(function* (
      secret: Effect.Effect<Redacted.Redacted, SecretMissing>,
    ) {
      if (!ADDRESS.test(site) || email === "") {
        return yield* RequestFailed.make({
          host: site,
          reason:
            "Set ATLASSIAN_URL, such as https://example.atlassian.net, and ATLASSIAN_EMAIL",
        });
      }
      const token = yield* secret;
      const plain = Redacted.value(token);
      // A token with scopes works only at this address.
      const base =
        cloudId === ""
          ? site
          : `https://api.atlassian.com/ex/${product}/${cloudId}`;
      const complete = (request: HttpClientRequest.HttpClientRequest) =>
        request.pipe(
          HttpClientRequest.prependUrl(base),
          HttpClientRequest.basicAuth(email, token),
          HttpClientRequest.acceptJson,
        );
      /** Suco hides the token itself, but does not know these. A server can leave out the `=` at the end. */
      const hidden = [
        Base64.encode(`${email}:${plain}`),
        Base64.encode(plain),
        email,
      ].map((text) => text.replace(/=+$/u, ""));
      const hide = (why: RequestFailed | RequestUncertain) => ({
        host: why.host,
        ...(why.status === undefined ? {} : { status: why.status }),
        reason: hidden.reduce(
          (text, one) => text.replaceAll(one, "<redacted>"),
          why.reason,
        ),
      });
      const get = <A>(
        path: string,
        reply: Schema.Codec<A, unknown>,
        urlParams: Readonly<Record<string, string | number | undefined>> = {},
      ) =>
        read(
          complete(HttpClientRequest.get(path, { urlParams })),
          Schema.fromJsonString(reply),
        ).pipe(Effect.mapError((error) => RequestFailed.make(hide(error))));
      const post = <A>(
        path: string,
        body: unknown,
        reply: Schema.Codec<A, string>,
      ) =>
        write(
          HttpClientRequest.post(path).pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
            complete,
          ),
          reply,
        ).pipe(
          Effect.catchTags({
            RequestFailed: (error) =>
              Effect.fail(RequestFailed.make(hide(error))),
            RequestUncertain: (error) =>
              Effect.fail(RequestUncertain.make(hide(error))),
          }),
        );
      // With a wrong or old token, a search answers 200 and finds nothing.
      yield* get(user, Struct({ accountId: Schema.NonEmptyString })).pipe(
        Effect.mapError((why) =>
          RequestFailed.make({
            ...hide(why),
            reason: `The sign-in did not work: ${why.reason}`,
          }),
        ),
      );
      return { site, get, post };
    });
  });

export const makeConfluence = makeConnect(
  "confluence",
  "/wiki/rest/api/user/current",
);
export const makeJira = Effect.map(
  makeConnect("jira", "/rest/api/2/myself"),
  (connect) =>
    Effect.fnUntraced(function* (...given: Parameters<typeof connect>) {
      const { site, get, post } = yield* connect(...given);
      const linkTo = (key: string) => `${site}/browse/${key}`;
      const issueOf = (key: string, fields: typeof Fields.Type) => ({
        key,
        summary: fields.summary,
        status: fields.status.name,
        assignee: fields.assignee?.displayName ?? null,
        url: linkTo(key),
      });
      const search = (jql: string, most: number) =>
        Stream.paginate("", (token) =>
          get("/rest/api/2/search/jql", Page, {
            jql,
            fields: FIELDS,
            maxResults: Math.min(most + 1, 100),
            ...(token === "" ? {} : { nextPageToken: token }),
          }).pipe(
            Effect.filterOrFail(
              (page) =>
                isEnd(page) ||
                (Boolean(page.nextPageToken) && page.nextPageToken !== token),
              () =>
                RequestFailed.make({
                  host: site,
                  reason: "Jira has more issues, but does not give them",
                }),
            ),
            Effect.map((page) => [
              page.issues.map(({ key, fields }) => issueOf(key, fields)),
              isEnd(page)
                ? Option.none()
                : Option.fromNullishOr(page.nextPageToken),
            ]),
          ),
        ).pipe(
          Stream.take(most + 1),
          Stream.runCollect,
          Effect.timeoutOrElse({
            duration: "60 seconds",
            orElse: () =>
              RequestFailed.make({
                host: site,
                reason: "Jira did not give all issues in 60 seconds",
              }),
          }),
          Effect.map((all) => ({
            issues: all.slice(0, most),
            more: all.length > most,
          })),
        );
      return { get, post, search, issueOf, linkTo };
    }),
);
