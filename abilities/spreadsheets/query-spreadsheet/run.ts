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
/** What can be around the name of a table. In the name, it is there twice then. In `[ ]`, the name is as it is. */
const SIGNS = ["", '"', "`", "'"];
const Input = Schema.fromJsonString(Schema.Json);
const Output = Schema.fromJsonString(Schema.Struct(ANSWER));

export const QuerySpreadsheetImplementation = QuerySpreadsheet.implement(
  Effect.gen(function* () {
    const load = yield* makeLoad;
    const execute = yield* makeExecute;

    return Effect.fn(
      function* ({ files, sql }) {
        const { path, tables: all } = yield* load(files);
        const text = sql.toLowerCase();
        const named = all.filter(({ table }) =>
          SIGNS.some((sign) =>
            text.includes(table.toLowerCase().replaceAll(sign, sign + sign)),
          ),
        );
        // A table too many is better than a doubt that nobody hears of.
        const tables = named.length > 0 ? named : all;
        const unsure = tables.flatMap((one) =>
          one.unsure.map((why) => `${one.file}: ${why}`),
        );
        if (unsure.length > 0) {
          return yield* failed(
            `Say how to read this, or ask the user: ${unsure.join(". ")}`,
          );
        }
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
