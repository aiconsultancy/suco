// oxlint-disable effecttsgo/global-json -- it has no packages, and so no Schema
import { Database } from "bun:sqlite";
import { readFileSync, writeFileSync } from "node:fs";

// Nothing can stop a query of SQLite inside of Suco, so this is a program of its own. It has no packages.

const MOST_ROWS = 1000;
const MOST_CHARACTERS = 50_000;

/** A text, a comment, or a name between `"`, which is the only one with a group. */
const TOKENS =
  /'(?:''|[^'])*'|--[^\n]*|\/\*[^]*?\*\/|`[^`]*`|\[[^\]]*\]|"((?:""|[^"])*)"/u
    .source;
/**
 * SQLite takes `"Dat"` for a text if there is no such column, and then a filter lets all rows through.
 * In backticks, a wrong name is an error.
 */
const withStrictNames = (sql: string) =>
  sql.replaceAll(new RegExp(TOKENS, "gu"), (token, name?: string) =>
    name === undefined
      ? token
      : `\`${name.replaceAll('""', '"').replaceAll("`", "``")}\``,
  );

const NAME = "(?:sum|avg|total)";
/** Each comment here has only one end, or a sum after it could hide in another one. */
const GAP = String.raw`(?:\s|--[^\n]*(?:\n|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)*`;
/** The start of a sum, or a bracket. In backticks (x60), it is a sum only as a whole: `Total (EUR)` is a column. */
const BRACKETS = new RegExp(
  String.raw`(?<sum>(?:\x60${NAME}\x60|\[${NAME}\]|\b${NAME}\b)${GAP}\((?:${GAP}(?:distinct|all)\b)?)|${TOKENS}|[()]`,
  "giu",
);
/** Then it is no sum, but the name of a part, as in `WITH total(month, paid) AS (`. */
const IS_PART = /^\s*as\s*(?:(?:not\s+)?materialized\s*)?\(/iu;
/**
 * SQLite adds 1.234 for the text `1.234,56` and 0 for `n/a`, and says nothing. With this, it is an error.
 * A function gives a whole number back as INTEGER, and then 7 / 2 is 3. With `0.0 +`, it is 3.5.
 */
const withStrictSums = (sql: string) => {
  let done = "";
  let end = 0;
  /** For each open bracket: where the value of a sum starts, or nothing. */
  const open: Array<number | undefined> = [];
  for (const { 0: token, index, groups } of sql.matchAll(BRACKETS)) {
    done += sql.slice(end, index);
    end = index + token.length;
    const start = token === ")" ? open.pop() : undefined;
    if (start !== undefined && !IS_PART.test(sql.slice(end))) {
      done = `${done.slice(0, start)} 0.0 + refuse_text(${done.slice(start)})`;
    }
    done += token;
    if (groups?.["sum"] !== undefined) {
      open.push(done.length);
    } else if (token === "(") {
      open.push(undefined);
    }
  }
  return done + sql.slice(end);
};
const refuseText = <A>(value: A) => {
  if (typeof value !== "string") {
    return value;
  }
  throw new Error(
    `This adds up the text "${value.slice(0, 100)}". Look at the notes of \`read-spreadsheet\`. Only if the column has numbers too, you can leave the texts out with iif(typeof(x) = 'text', NULL, x) in place of x`,
  );
};

const valueOf = (value: unknown) => {
  if (typeof value === "bigint") {
    return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  }
  if (typeof value !== "number" || Number.isSafeInteger(value)) {
    return value;
  }
  // Excel has 15 digits too. The rest is noise, as in 0.30000000000000004. JSON has no Infinity.
  return Number.isFinite(value) ? Number(value.toPrecision(15)) : String(value);
};

try {
  const [file, sql] = JSON.parse(readFileSync(0, "utf8"));
  using db = new Database(file, { readonly: true, safeIntegers: true });
  db.function("refuse_text", refuseText);
  // The last `;` can have a comment after it.
  const text = sql.replace(new RegExp(`;${GAP}$`, "u"), "");
  // As a part of another SELECT, it can only read. This takes only the first statement.
  const prepare = (query: string) =>
    db.prepare(`SELECT * FROM (${query}\n) LIMIT ${MOST_ROWS + 1}`);
  const rows = prepare(withStrictSums(withStrictNames(text))).values();
  let size = 0;
  const some = rows
    .slice(0, MOST_ROWS)
    .map((row) => row.map(valueOf))
    .filter((row, index) => {
      size += JSON.stringify(row).length;
      return index === 0 || size <= MOST_CHARACTERS;
    });
  const more = some.length < rows.length;
  writeFileSync(
    1,
    // The names are those that the caller wrote.
    JSON.stringify({ columns: prepare(text).columnNames, rows: some, more }),
  );
} catch (cause) {
  writeFileSync(2, cause instanceof Error ? cause.message : String(cause));
  process.exitCode = 1;
}
