import { Effect, Schema, Stream } from "effect";

const {
  Array,
  Int,
  Literals,
  NonEmptyString,
  NullOr,
  optionalKey,
  String,
  Struct,
} = Schema;

export class SpreadsheetFailed extends Schema.TaggedError<SpreadsheetFailed>()(
  "SpreadsheetFailed",
  { reason: String },
) {}
export const failed = (reason: string) =>
  SpreadsheetFailed.make({ reason: reason.trim().slice(0, 2000) });
/** 28 is AB. */
export const lettersOf = (column: number): string =>
  column === 0
    ? ""
    : lettersOf(Math.floor((column - 1) / 26)) +
      globalThis.String.fromCharCode(65 + ((column - 1) % 26));
/** One limit around all of the work. */
export const inTime = Effect.timeoutOrElse({
  duration: "2 minutes",
  orElse: () => failed("It was not ready in two minutes"),
});

const Source = Struct({
  file: NonEmptyString.annotate({ description: "An .xlsx, .csv or .tsv file" }),
  sheet: optionalKey(
    NonEmptyString.annotate({ description: "Its exact name. Default: all" }),
  ),
  header: optionalKey(
    Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "The number of the row with the names of the columns, or 0 if there is none. They are A, B and so on then. Default: the first row that is nearly as wide as the widest",
    }),
  ),
  separator: optionalKey(
    Literals([",", ";", "|", "tab"]).annotate({
      description:
        'Only for a CSV: the sign between two cells. Default: the one that fits. If the file has only one column, and 1,23 in it is one number, it is ";"',
    }),
  ),
  decimal: optionalKey(
    Literals([".", ","]).annotate({
      description:
        'Only for a CSV: the sign before the decimals. With ".", 1,234 is 1234. With ",", it is 1.234. If the file does not show which, ask the user',
    }),
  ),
  dates: optionalKey(
    Literals(["dmy", "mdy"]).annotate({
      description:
        'Only for a CSV: the order of day and month. With "dmy", 05/10/2026 is in October. With "mdy", it is in May. If the file does not show which, ask the user',
    }),
  ),
});
export type Source = typeof Source.Type;
export const files = Schema.NonEmptyArray(Source).check(Schema.isMaxLength(20));

/** A date is a text such as 2026-10-05, because SQLite has no type for it. An empty cell is null. */
export const Value = NullOr(Schema.Union([String, Schema.Finite]));
export type Value = typeof Value.Type;
export const Cells = Array(Value);
/** In place of the value of a formula, if the file has none. */
export const NOT_CALCULATED = "#NOT CALCULATED";
/** What each answer says about a table. */
export const TABLE = {
  table: String,
  file: String,
  header: Int.annotate({
    description: "The number of the row with the names. The table is below it",
  }),
  rows: Int,
  notes: Array(String).annotate({
    description: "What can make a number wrong. Tell the user about it",
  }),
};

export interface Row {
  readonly row: number;
  /** The first is in column A. A hole is an empty cell. */
  readonly cells: ReadonlyArray<Value>;
  /** An area such as B4:B7 that starts in this row. It comes after all rows. */
  readonly merged?: string;
}
/** One piece at a time, because all at once need some GB of memory. */
export const bytesOf = (chunks: ReadonlyArray<Uint8Array>) =>
  Stream.fromIterable(chunks, { chunkSize: 1 });
export interface Sheet {
  /** Null in a CSV, which has no sheets. */
  readonly sheet: string | null;
  readonly isHidden: boolean;
  /** Why the numbers or dates of a column are still text. */
  readonly unsure: ReadonlyArray<string>;
  /** What the notes say about the currencies of a column. */
  readonly currencies: ReadonlyMap<number, string>;
  readonly rows: Stream.Stream<Row, SpreadsheetFailed>;
}
