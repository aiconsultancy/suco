import { Buffer, isUtf8 } from "node:buffer";
import { unescape } from "node:querystring";
import { Effect, Schema } from "effect";
import {
  type Ask,
  DatabaseFailed,
  MOST_ROWS,
  type Question,
} from "./contract.ts";
import { NAME_HINT } from "./hint.ts";

/** What a server sends, before Bun makes a `Date` or a number of it, and loses a part. */
const Column = Schema.Struct({
  name: Schema.String,
  type: Schema.Int,
});
const Bytes = Schema.NullOr(Schema.instanceOf(Uint8Array));
const Raw = Schema.Struct({
  columns: Schema.Array(Column),
  rows: Bytes.pipe(Schema.Array, Schema.Array),
});
/** The types that are a number, by their code in the protocol. */
const NUMBERS = {
  postgres: [20, 21, 23, 26, 700, 701],
  mysql: [1, 2, 3, 4, 5, 8, 9, 13],
};
// Type 16 is PostgreSQL boolean or MySQL BIT.
export const serverValue = (
  engine: keyof typeof NUMBERS,
  bytes: Uint8Array | null,
  column?: { readonly type: number },
) => {
  if (bytes === null) {
    return null;
  }
  const buffer = Buffer.from(bytes);
  const type = column?.type ?? 0;
  const binary = engine === "mysql" && type === 16;
  const text =
    !binary && isUtf8(bytes)
      ? buffer.toString()
      : `\\x${buffer.toString("hex")}`;
  if (engine === "postgres" && type === 16) {
    return text === "t";
  }
  // With too many digits it stays a text, because JSON would lose the last ones.
  const number = Number(text);
  const isExact = Number.isFinite(number) && String(number) === text;
  return NUMBERS[engine].includes(type) && isExact ? number : text;
};

/** MySQL names a column that is not there as 'Dat' or 't.Dat', and a place that it does not understand as '"Dat" …'. */
const isBetweenQuotes = (sql: string, reason: string) => {
  const name = /^Unknown column '(.*)' in '/su.exec(reason)?.[1];
  return name === undefined
    ? reason.includes(`near '"`)
    : [name, name.replace(/^.*\./su, "")].some((one) =>
        sql.includes(`"${one.replaceAll('"', '""')}"`),
      );
};

/** Open one connection that can only read. The end of the scope closes it, and so ends the transaction. */
export const openServer = Effect.fnUntraced(function* (
  engine: keyof typeof NUMBERS,
  address: string,
  seconds: number,
  isOwnSql: boolean,
) {
  const isPostgres = engine === "postgres";
  const url = URL.parse(address);
  const password = url?.password ?? "";
  const passwords = [password, unescape(password)].filter((p) => p.length >= 4);
  const hide = (text: string, secret: string) =>
    text.replaceAll(secret, "<redacted>");
  const fail = (cause: unknown) => {
    const hint = cause instanceof Bun.SQL.PostgresError && cause.hint;
    const text = cause instanceof Error ? cause.message : String(cause);
    const message = hint ? `${text}. ${hint}` : text;
    const masked = hide(hide(message, address), url?.href ?? address);
    return DatabaseFailed.make({ reason: passwords.reduce(hide, masked) });
  };
  const options = { max: 1, ...(isPostgres && { prepare: false }) };
  const client = yield* Effect.acquireRelease(
    Effect.try({ try: () => new Bun.SQL(address, options), catch: fail }),
    (open) => Effect.promise(() => open.close({ timeout: 0 })),
  );
  const connect = () => client.reserve();
  const session = yield* Effect.tryPromise({ try: connect, catch: fail });
  const send = (query: Bun.SQL.Query<unknown>) =>
    Effect.tryPromise({ try: () => query.raw(), catch: fail });
  const run = (sql: string, parameters: Question["parameters"] = []) =>
    send(session.unsafe(sql, [...parameters]));

  const time = String(seconds * 1000);
  if (isPostgres) {
    yield* run(`BEGIN READ ONLY; SET LOCAL statement_timeout = ${time}`);
  } else {
    const rows = `sql_select_limit = ${String(MOST_ROWS)}`;
    // Without this, `"Date"` is a text, and then a filter lets all rows through. `SHOW CREATE TABLE` changes with it.
    const names = isOwnSql
      ? ""
      : ", sql_mode = CONCAT(@@sql_mode, ',ANSI_QUOTES')";
    // The first comment is only for MariaDB, and the second one only for MySQL.
    yield* run(
      `SET ${rows}${names} /*M! , max_statement_time = ${String(seconds)} */ /*!50708 , max_execution_time = ${time} */`,
    );
    yield* run("START TRANSACTION READ ONLY");
  }

  const tableOf = Effect.fnUntraced(function* (rows: { columns?: unknown }) {
    const raw = yield* Schema.decodeUnknownEffect(Raw)({
      columns: rows.columns,
      rows,
    });
    return {
      columns: raw.columns.map(({ name }) => name),
      rows: raw.rows.map((row) =>
        row.map((bytes, index) =>
          serverValue(engine, bytes, raw.columns[index]),
        ),
      ),
    };
  }, Effect.mapError(fail));

  // In both, the server itself takes only one statement. A second one could end the transaction, and change something.
  const ask: Ask = Effect.fnUntraced(function* (question) {
    const { sql, parameters = [], explain = false } = question;
    if (isPostgres) {
      const text = explain
        ? `EXPLAIN ${sql}`
        : `DECLARE suco CURSOR FOR ${sql}`;
      const one = session.unsafe(text, [...parameters]);
      const plan = yield* send(session`${one}`);
      const fetch = `FETCH ${String(MOST_ROWS)} FROM suco`;
      return yield* tableOf(explain ? plan : yield* run(fetch));
    }
    const names = parameters.map((_, index) => `@suco${String(index)}`);
    const all = ["@suco", ...names].map((name) => `${name} = ?`).join();
    const text = explain ? `EXPLAIN FORMAT=JSON ${sql}` : sql;
    yield* run(`SET ${all}`, [text, ...parameters]);
    yield* run("PREPARE suco FROM @suco").pipe(
      Effect.mapError(({ reason }) =>
        DatabaseFailed.make({
          reason: isBetweenQuotes(sql, reason)
            ? `${reason}. ${NAME_HINT}`
            : reason,
        }),
      ),
    );
    const using = names.length > 0 ? `USING ${names.join()}` : "";
    return yield* tableOf(yield* run(`EXECUTE suco ${using}`));
  });
  return ask;
});
