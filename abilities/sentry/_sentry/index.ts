// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Redacted, Schema, Struct } from "effect";
import { HttpClientRequest } from "effect/http";
import { hideSecrets } from "suco/hide";

const { Finite, FiniteFromString, NullOr, String } = Schema;

export const SENTRY_SECRETS = {
  SENTRY_TOKEN:
    "a token of a person or of an internal integration of Sentry, with `event:read`, and `event:write` for a change",
};
const Slug = String.check(Schema.isPattern(/^[\w-]+$/u));
export const target = {
  organization: Slug.annotate({
    description: "Its name in the address, such as acme",
  }),
  issue: Slug.annotate({ description: "Its `id`, or its `shortId`" }),
};

const LONGEST = 1000;

/** Make a function that gives the requests about the issues of an organization, and hides secrets in a text and cuts it. */
export const makeAtIssues = Effect.map(
  Config.String("SENTRY_URL").pipe(Config.withDefault("https://sentry.io")),
  (server) => (organization: string, token: Redacted.Redacted) => {
    const base = `${server.replace(/\/+$/u, "")}/api/0/organizations/${organization}/issues`;
    const complete = (request: HttpClientRequest.HttpClientRequest) =>
      request.pipe(
        HttpClientRequest.prependUrl(base),
        HttpClientRequest.bearerToken(token),
      );
    return {
      get: (path: string, urlParams = {}) =>
        complete(HttpClientRequest.get(path, { urlParams })),
      put: (path: string, body: object) =>
        HttpClientRequest.put(path).pipe(
          HttpClientRequest.bodyJsonUnsafe(body),
          complete,
        ),
      cut: (text: string) => {
        // Before a cut can leave a part of it.
        const all = hideSecrets(
          text.replaceAll(Redacted.value(token), "<redacted>"),
        );
        return all.length > LONGEST ? `${all.slice(0, LONGEST)}…` : all;
      },
    };
  },
);

/** Sentry gives null or leaves it out, by its version and by the program that sent the event. */
export const maybe = <S extends Schema.Top>(one: S) =>
  NullOr(one).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)));
const Text = maybe(String);
const Count = maybe(Schema.Union([Finite, FiniteFromString]));
const Plain = Schema.Struct({
  id: String,
  shortId: Text,
  title: Text,
  culprit: Text,
  status: String,
  substatus: Text,
  count: Count,
  userCount: Count,
  firstSeen: Text,
  lastSeen: Text,
});
export const Issue = Schema.Struct({
  ...Plain.fields,
  project: Schema.Struct({ slug: String }),
  permalink: Text,
  statusDetails: maybe(
    Schema.Struct({
      inNextRelease: maybe(Schema.Boolean),
      inRelease: Text,
      ignoreUntil: Text,
    }),
  ),
  assignedTo: maybe(Schema.Struct({ type: String, id: String, name: Text })),
});

export const Summary = Schema.Struct({
  ...Plain.mapFields(Struct.map(Schema.toType)).fields,
  project: String,
  url: NullOr(String),
  details: NullOr(String).annotate({
    description:
      "Until when it is ignored, or the release that resolves it, or `next release`. With versions such as 1.4.0, Sentry names the newest one for the next release, and means those after it",
  }),
  assignedTo: NullOr(String).annotate({
    description: "Such as `team:23 Payments`",
  }),
});

export const summaryOf = (
  {
    project,
    permalink,
    statusDetails,
    assignedTo: who,
    ...issue
  }: typeof Issue.Type,
  cut: (text: string) => string,
) => ({
  ...issue,
  title: issue.title && cut(issue.title),
  culprit: issue.culprit && cut(issue.culprit),
  project: project.slug,
  url: permalink,
  details: statusDetails?.inNextRelease
    ? "next release"
    : (statusDetails?.inRelease ?? statusDetails?.ignoreUntil ?? null),
  assignedTo: who && `${who.type}:${who.id} ${who.name ?? ""}`.trim(),
});
