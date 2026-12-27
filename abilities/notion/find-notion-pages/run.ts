import { Effect, Schema } from "effect";
import { About, Properties, titleOf, Words } from "../_notion/properties.ts";
import { LAST_CHANGED, makeNotion } from "../_notion/service.ts";
import { FindNotionPages } from "./contract.ts";

const Found = Schema.Struct({
  ...About,
  object: Schema.Literals(["page", "data_source"]),
  /** A page has it as one of its properties. */
  title: Schema.optionalKey(Words),
  properties: Properties,
});

export const FindNotionPagesImplementation = FindNotionPages.implement(
  Effect.map(makeNotion, (connect) =>
    Effect.fn(function* ({ title: query, kind, from }, { secrets }) {
      const { list } = connect(yield* secrets.NOTION_API_KEY);
      const value = kind === "database" ? "data_source" : kind;
      const { results, ...rest } = yield* list(
        "/search",
        {
          query,
          filter: value && { property: "object", value },
          sort: query === undefined ? LAST_CHANGED : undefined,
          start_cursor: from,
          page_size: 25,
        },
        Found,
      );
      const pages = results.map(({ object, title, properties, ...about }) => ({
        kind: object === "page" ? object : ("database" as const),
        title: title ?? titleOf(properties),
        ...about,
      }));
      return { pages, ...rest };
    }),
  ),
);
