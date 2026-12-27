// oxlint-disable effecttsgo/global-json -- it has no packages, and so no Schema
import { Database } from "bun:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { NAME_HINT } from "./hint.ts";

// Nothing can stop a query of SQLite inside of Suco, so this is a program of its own. It has no packages.

const valueOf = (value: unknown) => {
  if (value instanceof Uint8Array) {
    return `\\x${value.toHex()}`;
  }
  if (typeof value === "bigint") {
    return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  }
  // JSON has no Infinity, and would make it null.
  return value === Infinity || value === -Infinity ? String(value) : value;
};

try {
  const [file, sql, parameters, strict] = JSON.parse(readFileSync(0, "utf8"));
  using db = new Database(file, {
    readonly: true,
    safeIntegers: true,
    strict: true,
  });
  db.run("PRAGMA busy_timeout = 5000");
  const query = db.prepare(sql);
  try {
    // SQLite takes `"Dat"` for a text if there is no such column, and then a filter lets all rows through.
    db.prepare(strict);
  } catch (cause) {
    throw new Error(`${String(cause)}. ${NAME_HINT}`, { cause });
  }
  const rows = query.values(...parameters).map((row) => row.map(valueOf));
  writeFileSync(1, JSON.stringify({ columns: query.columnNames, rows }));
} catch (cause) {
  writeFileSync(2, cause instanceof Error ? cause.message : String(cause));
  process.exitCode = 1;
}
