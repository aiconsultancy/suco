import { Effect, Redacted, Schema } from "effect";
import { pageIdOf } from "../_notion/contract.ts";
import { About, Properties, show } from "../_notion/properties.ts";
import { makeNotion } from "../_notion/service.ts";
import { ReadNotionPage } from "./contract.ts";

const { Boolean, String, Struct } = Schema;
const Page = Struct({
  ...About,
  is_archived: Boolean,
  in_trash: Boolean,
  properties: Properties,
});
const Content = Struct({ markdown: String, truncated: Boolean });
/** At most 20,000 characters, up to the end of a line if there is one. */
const PART = /^(?:[^]{0,19999}(?:\n|$)|[^]{20000})/u;

export const ReadNotionPageImplementation = ReadNotionPage.implement(
  Effect.map(makeNotion, (connect) =>
    Effect.fn(function* ({ page, from = 0 }, { secrets }) {
      const token = yield* secrets.NOTION_API_KEY;
      const { get } = connect(token);
      const path = `/pages/${pageIdOf(page)}`;
      const [about, { markdown, truncated: gaps }] = yield* Effect.all(
        [get(path, Page), get(`${path}/markdown`, Content)],
        { concurrency: 2 },
      );
      // Suco hides only a whole token, and a part can end inside one.
      const all = markdown.replaceAll(Redacted.value(token), "<redacted>");
      const text = PART.exec(all.slice(from))?.[0] ?? "";
      const end = from + text.length;
      return {
        ...about,
        ...show(about.properties),
        text,
        length: all.length,
        next: end < all.length ? end : null,
        gaps,
      };
    }),
  ),
);
