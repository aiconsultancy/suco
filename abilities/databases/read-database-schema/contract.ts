import { Schema } from "effect";
import { Ability } from "suco";
import { DATABASE, Engine, where } from "../_databases/contract.ts";

export const MOST = 500;

export class ReadDatabaseSchema extends Ability("read-database-schema", {
  description:
    "Which tables and views does a database have, and what does one of them look like? With `table`, it also gives the columns, keys and indexes.",
  effect: "reads",
  input: {
    ...where,
    table: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description: "The exact name, without its schema",
      }),
    ),
  },
  output: {
    engine: Engine.annotate({ description: "MariaDB is `mysql` too" }),
    tables: Schema.Struct({
      schema: Schema.String,
      name: Schema.String,
      kind: Schema.String,
      definition: Schema.optionalKey(Schema.String),
    }).pipe(Schema.Array),
    more: Schema.Boolean.annotate({
      description: `True if there are more than ${String(MOST)}`,
    }),
  },
  ...DATABASE,
}) {}
