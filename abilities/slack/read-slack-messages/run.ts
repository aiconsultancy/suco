import { DateTime, Effect, Option, Schema } from "effect";
import { ifSet } from "suco";
import { inTime, makeSlack, maybe } from "../_slack/index.ts";
import {
  idsOf,
  linkOf,
  placeOf,
  Raw,
  tsOf,
  wholeOf,
} from "../_slack/messages.ts";
import { PAGE, ReadSlackMessages, REPLIES } from "./contract.ts";

const Page = Schema.Struct({
  messages: Schema.Array(Raw),
  has_more: maybe(Schema.Boolean),
  is_limited: maybe(Schema.Boolean),
});
const Workspace = Schema.Struct({ url: Schema.String });

export const ReadSlackMessagesImplementation = ReadSlackMessages.implement(
  Effect.map(makeSlack, (connect) =>
    Effect.fn(function* ({ of, next }, { secrets }) {
      const user = yield* ifSet(secrets.SLACK_USER_TOKEN);
      const token = Option.isSome(user)
        ? user.value
        : yield* secrets.SLACK_BOT_TOKEN;
      const { ask, idOf, namesOf } = connect(token);
      const { url: workspace } = yield* ask("auth.test", Workspace);

      const isThread = "thread" in of;
      const { channel, ts } = isThread
        ? placeOf(of.thread)
        : { channel: yield* idOf(of.channel), ts: "" };
      /**
       * A part of a thread, with its first message on top. Slack starts with the newest replies if it gets
       * no `oldest`, and leaves some out if it gets its cursor too.
       */
      const threadOf = (parent: string, after = parent) =>
        ask("conversations.replies", Page, {
          channel,
          ts: parent,
          oldest: after,
          limit: REPLIES,
        });
      /** For the link of a reply without its thread, Slack gives only this reply, which names the thread. */
      const parentOf = ask("conversations.replies", Page, {
        channel,
        ts,
        limit: 1,
      }).pipe(Effect.map(({ messages }) => messages[0]?.thread_ts ?? ts));
      const page = isThread
        ? yield* threadOf(yield* parentOf, next)
        : yield* ask("conversations.history", Page, {
            channel,
            oldest: of.since && tsOf(of.since),
            // Without it, Slack starts with the oldest messages after `since`.
            latest: next ?? tsOf(of.until ?? (yield* DateTime.now)),
            limit: PAGE,
          });
      const found = isThread
        ? page.messages.slice(0, 1).map((raw) => ({
            raw,
            replies: page.messages.slice(1),
            reason: "",
          }))
        : yield* Effect.forEach(
            page.messages,
            (raw) =>
              raw.reply_count
                ? threadOf(raw.ts).pipe(
                    Effect.match({
                      onSuccess: ({ messages }) => ({
                        raw,
                        replies: messages.filter((one) => one.ts !== raw.ts),
                        reason: "",
                      }),
                      onFailure: ({ reason }) => ({ raw, replies: [], reason }),
                    }),
                  )
                : Effect.succeed({ raw, replies: [], reason: "" }),
            { concurrency: 3 },
          );
      const all = found.flatMap(({ raw, replies }) => [raw, ...replies]);
      const names = yield* namesOf([channel, ...all.flatMap(idsOf)]);
      const urlOf = (raw: Raw) => linkOf(workspace, channel, raw);
      const show = (raw: Raw) => wholeOf(raw, urlOf(raw), names);
      return {
        channel: names.get(channel) ?? channel,
        messages: found.map(({ raw, replies }) => ({
          ...show(raw),
          replyCount: raw.reply_count ?? 0,
          replies: replies.map(show),
        })),
        unreadable: found.flatMap(({ raw, reason }) =>
          reason === "" ? [] : [{ url: urlOf(raw), reason }],
        ),
        next: (page.has_more && page.messages.at(-1)?.ts) || null,
        isLimited: page.is_limited ?? false,
      };
    }, inTime),
  ),
);
