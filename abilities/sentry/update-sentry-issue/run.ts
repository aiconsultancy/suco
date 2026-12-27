import { Effect, Schema } from "effect";
import { makeRead, makeWrite, RequestFailed } from "suco/http";
import {
  Issue,
  makeAtIssues,
  type Summary,
  summaryOf,
} from "../_sentry/index.ts";
import { UpdateSentryIssue } from "./contract.ts";

const Reply = Schema.fromJsonString(Issue);
const stateOf = ({ status, details, assignedTo }: typeof Summary.Type) =>
  [status, details, assignedTo].join("\n");

export const UpdateSentryIssueImplementation = UpdateSentryIssue.implement(
  Effect.gen(function* () {
    const read = yield* makeRead;
    const write = yield* makeWrite;
    const atIssues = yield* makeAtIssues;

    return Effect.fn(function* ({ organization, issue, change }, { secrets }) {
      const at = atIssues(organization, yield* secrets.SENTRY_TOKEN);
      const request = at.get(`/${issue}/`);
      const old = yield* read(request, Reply);
      // For an issue that somebody merged, Sentry gives the other one.
      if (![old.id, old.shortId].includes(issue.toUpperCase())) {
        return yield* RequestFailed.make({
          host: URL.parse(request.url)?.host ?? "",
          reason: `Nothing has changed, because ${issue} is a part of ${old.shortId ?? old.id} now. Give that one`,
        });
      }
      // The answer has the whole issue, as it is after the change.
      const saved = yield* write(at.put(`/${old.id}/`, change), Reply);
      const before = summaryOf(old, at.cut);
      const after = summaryOf(saved, at.cut);
      return { changed: stateOf(before) !== stateOf(after), before, after };
    });
  }),
);
