// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Ref, Schema } from "effect";
import { HttpClient } from "effect/http";
import { makeRead } from "suco/http";
import { Issue, makeAtIssues, summaryOf } from "../_sentry/index.ts";
import { FindSentryIssues } from "./contract.ts";

const Issues = Issue.pipe(Schema.Array, Schema.fromJsonString);

export const FindSentryIssuesImplementation = FindSentryIssues.implement(
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const atIssues = yield* makeAtIssues;

    return Effect.fn(function* (
      { organization, period = "24h", ...given },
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
      const issues = yield* read(
        get("/", { ...all, ...given, statsPeriod: period }),
        Issues,
      );
      return {
        issues: issues.map((one) => summaryOf(one, cut)),
        more: /rel="next"; results="true"/u.test(yield* Ref.get(link)),
      };
    });
  }),
);
