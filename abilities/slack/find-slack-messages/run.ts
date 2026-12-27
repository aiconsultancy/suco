import { DateTime, Effect, Schema } from "effect";
import { inTime, makeSlack, maybe, nextOf, PAGED } from "../_slack/index.ts";
import { idsIn, show, timeOf } from "../_slack/messages.ts";
import { FindSlackMessages } from "./contract.ts";

const { Array, Boolean, String, Struct } = Schema;
const Found = Struct({
  ...PAGED,
  results: Struct({
    messages: maybe(
      Array(
        Struct({
          author_name: maybe(String),
          author_user_id: maybe(String),
          channel_id: String,
          channel_name: maybe(String),
          message_ts: String,
          content: String,
          permalink: String,
        }),
      ),
    ),
  }),
  page_limit_reached: maybe(Boolean),
  failed_content_types: maybe(Array(String)),
  warning: maybe(String),
});

export const FindSlackMessagesImplementation = FindSlackMessages.implement(
  Effect.map(makeSlack, (connect) =>
    Effect.fn(function* (
      { query, since, until, where = ["public_channel"], next: cursor },
      { secrets },
    ) {
      const { ask, namesOf, refuse } = connect(yield* secrets.SLACK_USER_TOKEN);
      const found = yield* ask("assistant.search.context", Found, {
        query,
        channel_types: where.join(),
        content_types: "messages",
        include_bots: "true",
        include_archived_channels: "true",
        limit: 20,
        after: since && DateTime.toEpochSeconds(since),
        before: until && DateTime.toEpochSeconds(until),
        cursor,
      });
      const { messages } = found.results;
      // Slack can say `ok`, and name here what it could not look for.
      const isFailed =
        found.failed_content_types?.length ||
        found.warning?.includes("content_type_search_failed");
      if (isFailed || !messages) {
        return yield* refuse(
          "Slack could not search the messages. Try again later",
        );
      }
      const names = yield* namesOf(
        messages.flatMap(({ content }) => idsIn(content)),
      );
      const next = nextOf(found);
      return {
        messages: messages.map((one) => ({
          at: timeOf(one.message_ts),
          author: one.author_name || one.author_user_id || "unknown",
          channel: one.channel_name || one.channel_id,
          ...show(one.content, names),
          url: one.permalink,
        })),
        more: next !== null || found.page_limit_reached === true,
        next,
      };
    }, inTime),
  ),
);
