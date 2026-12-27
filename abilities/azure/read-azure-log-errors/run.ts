import { DateTime, Effect, Formatter, Record, Schema } from "effect";
import { hide } from "../_azure/clean.ts";
import { askEach, inTime, makeAz } from "../_azure/index.ts";
import { MOST, ReadAzureLogErrors, TABLES, Time } from "./contract.ts";

const { Array, Int, String, Struct, Tuple } = Schema;
/** The time, how many lines and errors, who says it, and what. */
const Row = Tuple([Time, Int, Int, String, String]);
const Answer = Struct({
  // With only a part of the rows, Azure gives an error with the HTTP status 200.
  error: Schema.optionalKey(
    Schema.Json.check(Schema.makeFilter((error) => Formatter.format(error))),
  ),
  tables: Tuple([Struct({ rows: Array(Row) })]),
});
const quoted = (text: string) => `'${text.replace(/[\\']/gu, "\\$&")}'`;

export const ReadAzureLogErrorsImplementation = ReadAzureLogErrors.implement(
  Effect.map(makeAz, (az) =>
    Effect.fn(function* ({ resource, minutes = 60, search, ...input }) {
      const to = input.to ?? (yield* DateTime.now);
      const from = DateTime.subtract(to, { minutes });
      const show = (id: string, query: string) =>
        az(String, ["resource", "show", `--ids=${id}`, `--query=${query}`]);
      const isWorkspace = /\/workspaces\/[^/]+$/iu.test(resource);
      const id = isWorkspace
        ? resource
        : yield* show(resource, "properties.WorkspaceResourceId");
      const workspace = yield* show(id, "properties.customerId");
      const url = `--url=https://api.loganalytics.io/v1/workspaces/${workspace}/query`;
      const where = `TimeGenerated >= datetime(${DateTime.formatIso(from)}) and TimeGenerated < datetime(${DateTime.formatIso(to)}) + 1ms and ${isWorkspace ? "true" : `_ResourceId =~ ${quoted(resource)}`}`;
      const wanted = search ? `text contains ${quoted(search)}` : "isError";
      const names = input.tables ?? Record.keys(TABLES).slice(0, 4);
      const tables = [...new Set(names)].map((table) => ({ table }));
      // Azure refuses a whole query for one table, so each table has its own.
      const { answers, unreadable } = yield* askEach(tables, ({ table }) => {
        const query = `let logs = ${table} | where ${where} | extend ${TABLES[table]} | project at = TimeGenerated, isError, stream, text;
union (logs | summarize at = min(at), lines = count(), errors = countif(isError) | where lines > 0 | extend stream = '', text = ''),
(logs | where ${wanted} | top ${MOST + 1} by at desc | extend lines = 0, errors = 0)
| project at, lines, errors, stream, text | order by lines desc, at desc`;
        const answer = az(Answer, ["rest", url], { query });
        return Effect.map(answer, (it) => ({ table, rows: it.tables[0].rows }));
      });
      // The first row of a table is about all its lines, if there is one.
      const sources = answers.flatMap(({ table, rows }) =>
        rows
          .slice(0, 1)
          .map(([oldest, lines, errors]) => ({ table, lines, errors, oldest })),
      );
      const all = answers
        .flatMap(({ table, rows }) =>
          rows.slice(1).map(([time, , , stream, text]) => {
            const whole = hide(text);
            // With `u`, this does not cut a character in two.
            const message = whole.replace(/^([^]{1000})[^]+$/u, "$1");
            const truncated = message !== whole;
            // It can be the address of a computer.
            return { time, table, stream: hide(stream), message, truncated };
          }),
        )
        .toSorted((one, other) => DateTime.Order(other.time, one.time));
      const events = all.slice(0, MOST);
      return { from, to, events, more: all.length > MOST, sources, unreadable };
    }, inTime),
  ),
);
