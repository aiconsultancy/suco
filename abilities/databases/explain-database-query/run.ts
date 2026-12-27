import { Effect } from "effect";
import { withDatabase } from "../_databases/use.ts";
import { ExplainDatabaseQuery } from "./contract.ts";

export const ExplainDatabaseQueryImplementation =
  ExplainDatabaseQuery.implement(
    withDatabase(({ sql, parameters = [] }, ask) =>
      Effect.map(ask({ sql, parameters, explain: true }), ({ rows }) => ({
        // In SQLite, the columns before the last one are only numbers.
        plan: rows.map((row) => String(row.at(-1))).join("\n"),
      })),
    ),
  );
