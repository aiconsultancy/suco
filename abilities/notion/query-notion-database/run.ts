import { Array, Effect, Record, Schema } from "effect";
import { idOf } from "../_notion/contract.ts";
import {
  About,
  Definitions,
  Properties,
  show,
  Words,
} from "../_notion/properties.ts";
import { LAST_CHANGED, makeNotion } from "../_notion/service.ts";
import { NotionMismatch, QueryNotionDatabase } from "./contract.ts";

const { String, Struct } = Schema;
const Database = Struct({
  data_sources: Schema.Array(Struct({ id: String, name: String })),
});
const DataSource = Struct({ title: Words, properties: Definitions });
const Row = Struct({ ...About, properties: Properties });

export const QueryNotionDatabaseImplementation = QueryNotionDatabase.implement(
  Effect.map(makeNotion, (connect) =>
    Effect.fn(function* (input, { secrets }) {
      const { get, list } = connect(yield* secrets.NOTION_API_KEY);
      const id = idOf(input.database);
      // An address has the ID of a database, and the rows are in its data sources.
      const { data_sources } = yield* get(`/databases/${id}`, Database).pipe(
        Effect.catchIf(
          ({ status }) => status === 404 || status === 400,
          () => Effect.succeed({ data_sources: [{ id, name: "" }] }),
        ),
      );
      const [only] = data_sources;
      if (only === undefined || data_sources.length > 1) {
        return yield* NotionMismatch.make({
          reason: `The connection can see ${data_sources.length} data sources in this database, and not one. If it only shows another database, give the address of that one. If not, give the ID of one of these: ${data_sources.map((one) => `${one.name} (${one.id})`).join(", ")}`,
        });
      }
      const source = `/data_sources/${only.id}`;
      const { title, properties } = yield* get(source, DataSource);
      const mismatch = (reason: string) =>
        NotionMismatch.make({ reason, properties });

      const { where = [], sorts = [LAST_CHANGED], show: names } = input;
      const and = yield* Effect.forEach(
        where,
        Effect.fnUntraced(function* ({ property, operator, value }) {
          const { type, select, multi_select, status } =
            yield* Effect.fromOption(Record.get(properties, property), () =>
              mismatch(`There is no property "${property}"`),
            );
          const options = (select ?? multi_select ?? status)?.options;
          const wrong = Array.ensure(value ?? []).filter(
            (one) => options?.includes(`${one}`) === false,
          );
          // Notion gives no rows for them. For a group, it says itself that there is none.
          if (wrong.length > 0 && !operator.startsWith("group_")) {
            return yield* mismatch(
              `"${property}" has no option ${wrong.join(", ")}`,
            );
          }
          const nothing = operator.startsWith("is_") ? true : {};
          return { property, [type]: { [operator]: value ?? nothing } };
        }),
      );
      const all = Object.keys(properties);
      const titles = all.filter((name) => properties[name]?.type === "title");
      const { results, ...rest } = yield* list(
        `${source}/query`,
        {
          filter: and.length > 0 ? { and } : undefined,
          sorts,
          start_cursor: input.from,
          page_size: 50,
          // In a wiki, there can also be databases between the rows.
          result_type: "page",
        },
        Row,
        names ? Array.union(titles, names) : all,
      ).pipe(
        Effect.catchIf(
          ({ status }) => status === 400,
          ({ reason }) => mismatch(reason),
        ),
      );
      const rows = results.map((row) => ({ ...row, ...show(row.properties) }));
      return { title, properties, rows, ...rest };
    }),
  ),
);
