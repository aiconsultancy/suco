import { Effect } from "effect";
import { withDatabase } from "../_databases/use.ts";
import { MOST, ReadDatabaseSchema } from "./contract.ts";

/** Each has one parameter, the name of a table or null. PostgreSQL has no `SHOW CREATE TABLE`. */
export const TABLES = {
  postgres: `SELECT n.nspname, c.relname,
      CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table' ELSE 'table' END,
      CASE WHEN $1::text IS NOT NULL THEN concat_ws(E'\\n',
        (SELECT string_agg(concat_ws(' ', quote_ident(a.attname), format_type(a.atttypid, a.atttypmod),
            CASE WHEN a.attnotnull THEN 'NOT NULL' END,
            CASE WHEN a.attgenerated <> '' THEN 'GENERATED ALWAYS AS (' || pg_get_expr(d.adbin, d.adrelid) || ') ' ||
              CASE WHEN a.attgenerated = 's' THEN 'STORED' ELSE 'VIRTUAL' END
            ELSE 'DEFAULT ' || pg_get_expr(d.adbin, d.adrelid) END), E'\\n' ORDER BY a.attnum)
          FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped),
        (SELECT string_agg(conname || ' ' || pg_get_constraintdef(oid), E'\\n' ORDER BY conname)
          FROM pg_constraint WHERE conrelid = c.oid AND contype <> 'n'),
        (SELECT string_agg(pg_get_indexdef(indexrelid) || CASE WHEN indisvalid THEN '' ELSE ' (not valid)' END, E'\\n')
          FROM pg_index WHERE indrelid = c.oid),
        CASE WHEN c.relkind = 'p' THEN 'PARTITION BY ' || pg_get_partkeydef(c.oid) END,
        CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid) END) END
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND c.relname = coalesce($1, c.relname) ORDER BY 1, 2`,
  mysql: `SELECT TABLE_SCHEMA, TABLE_NAME, LOWER(TABLE_TYPE), NULL FROM information_schema.TABLES
    WHERE TABLE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
      AND HEX(TABLE_NAME) = HEX(COALESCE(?, TABLE_NAME)) ORDER BY 1, 2`,
  sqlite: `SELECT 'main', name, type, CASE WHEN ?1 IS NOT NULL THEN
      (SELECT group_concat(sql, char(10)) FROM sqlite_schema WHERE tbl_name = t.name) END
    FROM sqlite_schema t WHERE type IN ('table', 'view') AND name NOT GLOB 'sqlite_*'
      AND name = coalesce(?1, name) ORDER BY name`,
};
const quote = (name: string) => "`" + name.replaceAll("`", "``") + "`";

export const ReadDatabaseSchemaImplementation = ReadDatabaseSchema.implement(
  withDatabase(
    Effect.fnUntraced(function* ({ table = null }, ask, engine) {
      const sql = TABLES[engine];
      const { rows } = yield* ask({ sql, parameters: [table], text: true });
      const all = rows
        .slice(0, MOST)
        .map((row) => row.map((value) => value && String(value)));
      const tables = yield* Effect.forEach(all, ([schema, name, kind, text]) =>
        Effect.gen(function* () {
          const one = {
            schema: schema || "",
            name: name || "",
            kind: kind || "",
          };
          if (engine !== "mysql" || table === null) {
            return text ? { ...one, definition: text } : one;
          }
          const shown = yield* ask({
            sql: `SHOW CREATE TABLE ${quote(one.schema)}.${quote(one.name)}`,
            text: true,
          });
          return { ...one, definition: String(shown.rows[0]?.[1]) };
        }),
      );
      return { engine, tables, more: rows.length > MOST };
    }),
  ),
);
