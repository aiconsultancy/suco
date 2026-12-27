import { type Effect, Schema } from "effect";
import { SecretMissing } from "suco";

const { Boolean, Finite, Int, NonEmptyString, Null, optionalKey, String } =
  Schema;

/** `reason` has the words of the database. */
export class DatabaseFailed extends Schema.TaggedError<DatabaseFailed>()(
  "DatabaseFailed",
  { reason: String },
) {}

/** What each contract needs. */
export const DATABASE = {
  errors: [SecretMissing, DatabaseFailed],
  secrets: {
    SUCO_DATABASE:
      "the address of a database, such as postgres://reader:<password>@host/shop or sqlite:/data/shop.db",
  },
} as const;
export const where = {
  database: optionalKey(
    NonEmptyString.annotate({
      description:
        "Its name, if SUCO_DATABASE has more than one. Without it, the error says their names",
    }),
  ),
  timeoutSeconds: optionalKey(
    Int.check(Schema.isBetween({ minimum: 1, maximum: 300 })).annotate({
      description: "Default: 30. A server stops the query then too",
    }),
  ),
};

/** MySQL and MariaDB drop a table also in a transaction that is READ ONLY, so look at the first word. */
const SELECT =
  /^(?:[\s(]|--[^\n]*\n|#[^\n]*\n|\/\*(?!M?!)(?:[^*]|\*(?!\/))*\*\/)*(?:SELECT|WITH)\b/iu;
const Value = Schema.Union([String, Finite, Boolean, Null]);
export const question = {
  ...where,
  // After the check, the JSON Schema would not have the description.
  sql: String.annotate({
    description:
      "One SELECT, also with WITH. For a value, write $1, $2 on PostgreSQL or ? on the others, and give it in `parameters`. Write a name between \" and a text between '",
  }).check(
    Schema.makeFilter((sql) => SELECT.test(sql) || "This takes only a SELECT"),
  ),
  parameters: optionalKey(Schema.Array(Value)),
};
export interface Question {
  readonly sql: string;
  readonly parameters?: ReadonlyArray<typeof Value.Type>;
  /** Give the plan of the query, and do not run it. */
  readonly explain?: boolean;
}

export const Engine = Schema.Literals(["postgres", "mysql", "sqlite"]);
export type Engine = typeof Engine.Type;
export const Table = Schema.Struct({
  columns: Schema.Array(String),
  rows: Value.pipe(Schema.Array, Schema.Array),
});
/** One more than an ability can give, to know if there are more. */
export const MOST_ROWS = 1001;
export type Ask = (
  question: Question,
) => Effect.Effect<typeof Table.Type, DatabaseFailed>;
