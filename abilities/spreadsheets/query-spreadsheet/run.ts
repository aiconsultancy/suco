import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import { makeExecute } from "suco/commands";
import { failed, inTime } from "../_spreadsheets/index.ts";
import { makeLoad, quote } from "../_spreadsheets/load.ts";
import { ANSWER, QuerySpreadsheet } from "./contract.ts";

const PROGRAM = fileURLToPath(
  new URL("../_spreadsheets/query-program.ts", import.meta.url),
);
// The compiled Suco is Bun too. In the folder where somebody works, Bun would run the code that its `bunfig.toml` names.
const OPTIONS = { env: { BUN_BE_BUN: "1" }, folder: dirname(PROGRAM) };
const Input = Schema.fromJsonString(Schema.Json);
const Output = Schema.fromJsonString(Schema.Struct(ANSWER));

export const QuerySpreadsheetImplementation = QuerySpreadsheet.implement(
  Effect.gen(function* () {
    const load = yield* makeLoad;
    const execute = yield* makeExecute;

    return Effect.fn(
      function* ({ files, sql }) {
        const { path, tables: all } = yield* load(files);
        const tables = all.filter(({ table }) =>
          sql.toLowerCase().includes(quote(table).slice(1, -1).toLowerCase()),
        );
        const { exitCode, stdout, stderr } = yield* execute(
          process.execPath,
          ["--no-env-file", PROGRAM],
          {
            ...OPTIONS,
            stdin: yield* Schema.encodeEffect(Input)([path, sql]),
          },
        );
        if (exitCode !== 0) {
          const names = all.map(
            ({ table, columns }) =>
              `${quote(table)} (${columns.map(({ name }) => quote(name)).join(", ")})`,
          );
          return yield* failed(
            `${stderr || `SQLite ended with ${String(exitCode)}`}. The tables are ${names.join(", ")}`,
          );
        }
        return { ...(yield* Schema.decodeEffect(Output)(stdout)), tables };
      },
      Effect.scoped,
      Effect.catchTags({
        CommandFailed: ({ reason }) => failed(reason),
        SchemaError: ({ message }) => failed(message),
      }),
      inTime,
    );
  }),
);
