import { Effect } from "effect";
import { failed, makeGetText } from "../_web-pages/fetch.ts";
import { toMarkdown } from "../_web-pages/html.ts";
import { LONGEST, ReadWebPage } from "./contract.ts";

/** Some websites give agents Markdown if they ask for it. */
const ACCEPT = "text/markdown, text/html;q=0.9, */*;q=0.5";

/** An emoji has two units, and a cut between them would break it. */
const HALF = /[\uD800-\uDBFF]$/u;
const TOO_MUCH =
  "The page has more than 250000 elements, or it gets much larger as Markdown";

export const ReadWebPageImplementation = ReadWebPage.implement(
  Effect.map(makeGetText, (getText) =>
    Effect.fn(function* ({ url: address, from = 0, whole }) {
      const { url, text: all, isHtml } = yield* getText(address, ACCEPT);
      const { title, text, tryBrowser, isTooMuch } = isHtml
        ? toMarkdown(all, url, whole)
        : { title: "", text: all, tryBrowser: false, isTooMuch: false };
      if (isTooMuch) {
        return yield* failed(url, TOO_MUCH);
      }
      const part = text.slice(from, from + LONGEST).replace(HALF, "");
      return {
        url,
        title,
        text: part,
        length: text.length,
        next: from + part.length < text.length ? from + part.length : null,
        tryBrowser,
      };
    }),
  ),
);
