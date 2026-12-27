import { Effect } from "effect";
import type { Table } from "../_databases/contract.ts";
import { withDatabase } from "../_databases/use.ts";
import { LONGEST, MOST, QueryDatabase } from "./contract.ts";

type Rows = (typeof Table.Type)["rows"];
const isLong = (value: Rows[0][0] | undefined) =>
  typeof value === "string" && value.length > LONGEST;
const cut = (value: Rows[0][0]) =>
  typeof value === "string" ? value.slice(0, LONGEST).toWellFormed() : value;

export const pageOf = ({ columns, rows }: typeof Table.Type, limit: number) => {
  let size = 0;
  const some = rows.slice(0, limit).filter((row, index) => {
    size += row.map(cut).join().length;
    return index === 0 || size <= MOST;
  });
  return {
    columns,
    rows: some.map((row) => row.map(cut)),
    more: some.length < rows.length,
    truncated: [
      ...new Set(
        columns.filter((_, at) => some.some((row) => isLong(row[at]))),
      ),
    ],
  };
};

export const QueryDatabaseImplementation = QueryDatabase.implement(
  withDatabase(({ sql, parameters = [], limit = 100 }, ask) =>
    Effect.map(ask({ sql, parameters }), (table) => pageOf(table, limit)),
  ),
);
