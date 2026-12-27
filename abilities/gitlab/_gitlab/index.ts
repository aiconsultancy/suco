// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, identity, Option, Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

export const GITLAB_SECRETS = {
  GITLAB_TOKEN:
    "a GitLab access token (`api` for writes, `read_api` for private reads), from User Settings > Access Tokens",
};
export const Project = Schema.String.check(
  Schema.isPattern(/^(?:[1-9]\d*|[\w.-]+(?:\/[\w.-]+)+)$/u),
).annotate({ description: "Its path, such as group/project, or its number" });

/** Make a function that completes a request with the address of a project and the token. */
export const makeAtProject = Effect.map(
  Config.String("GITLAB_URL").pipe(Config.withDefault("https://gitlab.com")),
  (server) => (project: string, token: Option.Option<Redacted.Redacted>) => {
    const base = `${server.replace(/\/+$/u, "")}/api/v4/projects/${encodeURIComponent(project)}`;
    const authenticate = Option.match(token, {
      onNone: () => identity<HttpClientRequest.HttpClientRequest>,
      onSome: (value) =>
        HttpClientRequest.setHeader("private-token", Redacted.value(value)),
    });
    return (request: HttpClientRequest.HttpClientRequest) =>
      request.pipe(HttpClientRequest.prependUrl(base), authenticate);
  },
);
