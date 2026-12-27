import { Effect, Schema } from "effect";
import { makeRead } from "suco/http";
import { Issue, makeAtIssues, summaryOf } from "../_sentry/index.ts";
import { ReadSentryIssue } from "./contract.ts";
import { Event, showEvent } from "./event.ts";

export const ReadSentryIssueImplementation = ReadSentryIssue.implement(
  Effect.gen(function* () {
    const read = yield* makeRead;
    const atIssues = yield* makeAtIssues;

    return Effect.fn(function* (
      { organization, issue, environment },
      { secrets },
    ) {
      const { get, cut } = atIssues(organization, yield* secrets.SENTRY_TOKEN);
      const found = yield* read(
        get(`/${issue}/`),
        Schema.fromJsonString(Issue),
      );
      const event = yield* read(
        get(`/${found.id}/events/latest/`, { environment }),
        Schema.fromJsonString(Event),
      ).pipe(
        Effect.map((newest) => showEvent(newest, cut)),
        Effect.catchIf(
          ({ status }) => status === 404,
          () => Effect.succeed(null),
        ),
      );
      return { issue: summaryOf(found, cut), event };
    });
  }),
);
