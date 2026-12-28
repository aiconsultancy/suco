// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Ref, Schema } from "effect";
import { HttpClient } from "effect/http";
import { makeRead, RequestFailed } from "suco/http";
import { Issue, makeAtIssues, summaryOf } from "../_sentry/index.ts";
import { FindSentryIssues } from "./contract.ts";

const Issues = Issue.pipe(Schema.Array, Schema.fromJsonString);

const parametersOf = (entry: string) => {
  const params = new Map<string, string>();
  const parts = /^\s*<[^>]+>\s*;(.+)$/u.exec(entry)?.[1];
  for (const part of parts?.split(";") ?? []) {
    const [, key, quoted, bare] =
      /^\s*([\w-]+)\s*=\s*(?:"([^"]*)"|([^\s"]+))\s*$/u.exec(part) ?? [];
    if (!key || params.has(key.toLowerCase())) {
      return undefined;
    }
    params.set(key.toLowerCase(), quoted ?? bare ?? "");
  }
  return params;
};

const nextCursor = Effect.fnUntraced(function* (link: string) {
  if (!link) {
    return undefined;
  }
  const invalid = RequestFailed.make({
    host: "Sentry",
    reason: "Invalid pagination header",
  });
  const links = link.split(/,\s*(?=<)/u).map(parametersOf);
  const next = links.filter((params) => params?.get("rel") === "next");
  const [params] = next;
  if (next.length !== 1 || !params || links.some((one) => !one?.get("rel"))) {
    return yield* invalid;
  }
  const results = params.get("results");
  if (results === "false") {
    return undefined;
  }
  const cursor = params.get("cursor");
  if (results !== "true" || !cursor?.trim()) {
    return yield* invalid;
  }
  return cursor;
});

export const FindSentryIssuesImplementation = FindSentryIssues.implement(
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const atIssues = yield* makeAtIssues;

    return Effect.fn(function* (
      { organization, period = "24h", pages = 1, ...given },
      { secrets },
    ) {
      const { get, cut } = atIssues(organization, yield* secrets.SENTRY_TOKEN);
      // An older Sentry can give fewer than `limit` though there are more, so only this header tells it.
      const link = yield* Ref.make("");
      const read = yield* Effect.provideService(
        makeRead,
        HttpClient.HttpClient,
        HttpClient.tap(http, ({ headers }) =>
          Ref.set(link, headers["link"] ?? ""),
        ),
      );
      // Without a project, Sentry takes only those of the teams of the user, and -1 is for all that he can see.
      const all = { query: "is:unresolved", limit: 20, project: -1 };
      const params = { ...all, ...given, statsPeriod: period };
      const issues = [...(yield* read(get("/", params), Issues))];
      let cursor = yield* nextCursor(yield* Ref.get(link));
      for (let page = 1; page < pages && cursor !== undefined; page++) {
        // Use only the cursor. Never forward the token to an address from the response.
        issues.push(...(yield* read(get("/", { ...params, cursor }), Issues)));
        cursor = yield* nextCursor(yield* Ref.get(link));
      }
      return {
        issues: issues.map((one) => summaryOf(one, cut)),
        more: cursor !== undefined,
      };
    });
  }),
);
