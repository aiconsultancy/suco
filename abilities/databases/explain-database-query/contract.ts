import { Schema } from "effect";
import { Ability } from "suco";
import { DATABASE, question } from "../_databases/contract.ts";

export class ExplainDatabaseQuery extends Ability("explain-database-query", {
  description:
    "Why is this SELECT slow? Gives the plan of the database for it, for example if it uses an index. It does not run the query, so all numbers are estimates.",
  effect: "reads",
  input: question,
  output: { plan: Schema.String },
  ...DATABASE,
}) {}
