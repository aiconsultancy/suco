import { Array, DateTime, Effect, Order } from "effect";
import { failed, makeGetText } from "../_web-pages/fetch.ts";
import { ReadWebFeed } from "./contract.ts";
import { entryOf, feedsOf, isFeed, readFeed } from "./feed.ts";

const ACCEPT =
  "application/atom+xml, application/rss+xml, application/feed+json, */*;q=0.5";

export const ReadWebFeedImplementation = ReadWebFeed.implement(
  Effect.map(makeGetText, (getText) =>
    Effect.fn(function* ({ url: address, since, limit = 20 }) {
      const first = yield* getText(address, ACCEPT);
      const [feed, ...otherFeeds] = isFeed(first.text)
        ? [first.url]
        : feedsOf(first.text, first.url);
      if (feed === undefined) {
        return yield* failed(
          first.url,
          "This is no RSS, Atom or JSON feed, and no page that names one",
        );
      }
      const { url, text } =
        feed === first.url ? first : yield* getText(feed, ACCEPT, address);
      const { title, entries } = yield* readFeed(text, url);
      const start = since === undefined ? "" : DateTime.formatIso(since);
      const found = Array.sortWith(
        entries.filter(({ published }) => (published ?? "") >= start),
        ({ published }) => published ?? "",
        Order.flip(Order.String),
      );
      return {
        url,
        title,
        entries: found.slice(0, limit).map(entryOf),
        more: found.length > limit,
        undated:
          start === ""
            ? 0
            : entries.filter(({ published }) => published === null).length,
        otherFeeds,
      };
    }),
  ),
);
