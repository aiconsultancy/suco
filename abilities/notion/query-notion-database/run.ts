import { Array, Effect } from "effect";
import { idOf } from "../_notion/contract.ts";
import {
  definitionOf,
  NotionMismatch,
  Page,
  show,
  titlesIn,
  wrongOptions,
} from "../_notion/properties.ts";
import { LAST_CHANGED, makeNotion } from "../_notion/service.ts";
import { QueryNotionDatabase } from "./contract.ts";

export const QueryNotionDatabaseImplementation = QueryNotionDatabase.implement(
  Effect.map(makeNotion, (connect) =>
    Effect.fn(function* (input, { secrets }) {
      const { list, source } = connect(yield* secrets.NOTION_API_KEY);
      const { id, title, properties } = yield* source(idOf(input.database));
      const mismatch = (reason: string) =>
        NotionMismatch.make({ reason, properties });

      const { where = [], sorts = [LAST_CHANGED], show: names } = input;
      const and = yield* Effect.forEach(
        where,
        Effect.fnUntraced(function* ({ property, operator, value }) {
          const definition = yield* definitionOf(properties, property);
          const wrong = wrongOptions(definition, value);
          // Notion gives no rows for them. For a group, it says itself that there is none.
          if (wrong.length > 0 && !operator.startsWith("group_")) {
            return yield* mismatch(
              `"${property}" has no option ${wrong.join(", ")}`,
            );
          }
          const nothing = operator.startsWith("is_") ? true : {};
          const condition = { [operator]: value ?? nothing };
          return { property, [definition.type]: condition };
        }),
      );
      const all = Object.keys(properties);
      const { results, ...rest } = yield* list(
        `/data_sources/${id}/query`,
        {
          filter: and.length > 0 ? { and } : undefined,
          sorts,
          start_cursor: input.from,
          page_size: 50,
          // In a wiki, there can also be databases between the rows.
          result_type: "page",
        },
        Page,
        names ? Array.union(titlesIn(properties), names) : all,
      ).pipe(
        Effect.catchIf(
          ({ status }) => status === 400,
          ({ reason }) => mismatch(reason),
        ),
      );
      const rows = results.map(show);
      return { title, properties, rows, ...rest };
    }),
  ),
);
