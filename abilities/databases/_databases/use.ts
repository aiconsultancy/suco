import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Duration, Effect, Redacted, Schema } from "effect";
import type { SecretMissing } from "suco";
import { makeExecute } from "suco/commands";
import {
  type Ask,
  DatabaseFailed,
  type Engine,
  MOST_ROWS,
  Table,
  type where,
} from "./contract.ts";
import { openServer } from "./server.ts";

const failed = (reason: string) => DatabaseFailed.make({ reason });
const ENGINES: Readonly<Record<string, Engine | undefined>> = {
  postgres: "postgres",
  postgresql: "postgres",
  mysql: "mysql",
  mariadb: "mysql",
  sqlite: "sqlite",
};

const PROGRAM = fileURLToPath(new URL("./sqlite-program.ts", import.meta.url));
// The compiled Suco is Bun too. In the folder where somebody works, Bun would run the code that its `bunfig.toml` names.
const OPTIONS = {
  // The secret can have the passwords of other databases.
  env: { BUN_BE_BUN: "1", SUCO_DATABASE: undefined },
  folder: dirname(PROGRAM),
};
const Input = Schema.fromJsonString(Schema.Json);
const Output = Schema.fromJsonString(Table);
const SQLITE_TOKENS =
  /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\n]*|\/\*[^]*?(?:\*\/|$)|(;)/gu;
const COMMENTS = /--[^\n]*|\/\*[^]*?\*\//gu;
/** The same query with each `"name"` in backticks, where SQLite never takes a name for a text. */
const withStrictNames = (sql: string) =>
  sql.replaceAll(SQLITE_TOKENS, (token) =>
    token.startsWith('"')
      ? `\`${token.slice(1, -1).replaceAll('""', '"').replaceAll("`", "``")}\``
      : token,
  );

const openSqlite =
  (execute: Effect.Success<typeof makeExecute>, file: string): Ask =>
  ({ sql, parameters = [], explain }) =>
    Effect.gen(function* () {
      const end = Iterator.from(sql.matchAll(SQLITE_TOKENS)).find(
        (token) => token[1],
      );
      const tail = end ? sql.slice(end.index + 1) : "";
      if (sql.includes("\0") || tail.replace(COMMENTS, "").trim() !== "") {
        return yield* failed("Use one statement.");
      }
      const one = sql.slice(0, end?.index);
      const text = explain
        ? `EXPLAIN QUERY PLAN ${one}`
        : `SELECT * FROM (${one}\n) LIMIT ${String(MOST_ROWS)}`;
      const stdin = yield* Schema.encodeEffect(Input)([
        file,
        text,
        parameters,
        withStrictNames(text),
      ]);
      const { exitCode, stdout, stderr } = yield* execute(
        process.execPath,
        ["--no-env-file", PROGRAM],
        { ...OPTIONS, stdin },
      );
      const error = stderr || `SQLite ended with ${String(exitCode)}`;
      return exitCode === 0
        ? yield* Schema.decodeEffect(Output)(stdout)
        : yield* failed(error);
    }).pipe(
      Effect.catchTags({
        CommandFailed: ({ reason }) => failed(reason),
        SchemaError: ({ message }) => failed(message),
      }),
    );

const addressOf = (secret: string, database: string | undefined) => {
  const address = secret.trim();
  const parts = address.startsWith("sqlite:")
    ? [address]
    : address.split(/\s+/u);
  const entries = parts.map((part) => /^([\w-]+)=(\S+)$/u.exec(part));
  const all = entries.every((entry) => entry !== null) ? entries : [];
  // With a comma between two, the first server would get the password of the second.
  const isJoined = parts.some((part) => part.split("://").length > 2);
  if (isJoined || (parts.length > 1 && all.length === 0)) {
    return failed(
      "Give each database a name in SUCO_DATABASE. Use name=address, with a space between two.",
    );
  }
  if (all.length === 0 && database === undefined) {
    return Effect.succeed(address);
  }
  const [one, other] = all.filter(([, name]) => name === (database ?? name));
  const names = all.map(([, name]) => name).join(", ") || "one without a name";
  return one?.[2] && !other
    ? Effect.succeed(one[2])
    : failed(`Give the name of one database. SUCO_DATABASE has ${names}`);
};

type Where = Schema.Struct.Type<typeof where>;
type Secret = Effect.Effect<Redacted.Redacted, SecretMissing>;
type Settings = { readonly secrets: { readonly SUCO_DATABASE: Secret } };

/** Make a handler that opens the database, does this work, and closes it after that or when the time is up. */
export const withDatabase = <Input extends Where, A>(
  work: (
    input: Input,
    ask: Ask,
    engine: Engine,
  ) => Effect.Effect<A, DatabaseFailed>,
  /** True if the SQL is from the ability itself, and not from its input. */
  isOwnSql = false,
) =>
  Effect.map(makeExecute, (execute) =>
    Effect.fnUntraced(function* (input: Input, { secrets }: Settings) {
      const { database, timeoutSeconds = 30 } = input;
      const all = Redacted.value(yield* secrets.SUCO_DATABASE);
      const address = yield* addressOf(all, database);
      const engine = ENGINES[address.replace(/:.*/su, "")];
      if (engine === undefined) {
        const known = Object.keys(ENGINES).join(", ");
        return yield* failed(`SUCO_DATABASE must start with one of ${known}`);
      }
      const open =
        engine === "sqlite"
          ? Effect.succeed(openSqlite(execute, address.slice(7)))
          : openServer(engine, address, timeoutSeconds, isOwnSql);
      return yield* open.pipe(
        Effect.flatMap((ask) => work(input, ask, engine)),
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: Duration.seconds(timeoutSeconds),
          orElse: () =>
            failed(`No answer in ${String(timeoutSeconds)} seconds`),
        }),
      );
    }),
  );
