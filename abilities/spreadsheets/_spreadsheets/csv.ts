import { isUtf8 } from "node:buffer";
import { Effect, Stream } from "effect";
import { Csv } from "effect/encoding";
import {
  amountOf,
  isOneCurrency,
  sayCurrencies,
  type Signs,
} from "./currency.ts";
import {
  bytesOf,
  failed,
  lettersOf,
  type Sheet,
  type Source,
} from "./index.ts";

/** Excel keeps 15 digits. With more, or with a zero in front, it is a code and no number. */
const CODE = /^[+-]?0\d[^./-]*$|^-?\d{16}/u;
const NUMBERS = {
  ".": /^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?(?:[eE][+-]\d+)?$/u,
  ",": /^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:\.\d{3})+)(?:,\d+)?$/u,
};
const DATE =
  /^(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})(?:[T ]((?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?))?$/u;
/** `1,23` or `- 1,23`: one number, or two cells with a comma between them. */
const PAIR =
  /^(?:[^\p{L}\d,]*[^\p{L}\d,.])?[\d.]+,\d[\d.]*(?:[^\p{L}\d,.][^\p{L}\d,]*)?$/u;
const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u;

const numberIn = (text: string, decimal: "." | ",", sign: string) => {
  if (!NUMBERS[decimal].test(text)) {
    return [];
  }
  const others = decimal === "." ? "," : ".";
  const number = text.replaceAll(others, "").replace(",", ".");
  return [Number(sign === "%" ? `${number}e-2` : number)];
};
const dateIn = (text: string, order: "dmy" | "mdy") => {
  const [, one = "", , two = "", three = "", clock] = DATE.exec(text) ?? [];
  const [month, day] = order === "mdy" ? [one, two] : [two, one];
  // With the year in front, the order is clear.
  const date = (one.length === 4 ? [one, two, three] : [three, month, day])
    .map((part) => part.padStart(2, "0"))
    .join("-");
  if (!DAY.test(date)) {
    return [];
  }
  return [clock ? `${date} ${clock.padStart(5, "0")}` : date];
};
/** What a text is in each way to read it, or nothing. If the caller says the way, both are the same. */
const waysOf = (
  { sign, number: text }: ReturnType<typeof amountOf>,
  { decimal, dates }: Source,
) => {
  if (!/^-?\d/u.test(text)) {
    return [];
  }
  const numbers = [
    ...numberIn(text, decimal ?? ".", sign),
    ...numberIn(text, decimal ?? ",", sign),
  ];
  // With a currency, it is no date, but a version such as R12.1.2026.
  return sign
    ? numbers
    : [
        ...numbers,
        ...dateIn(text, dates ?? "dmy"),
        // Nobody writes the month first with dots.
        ...dateIn(text, dates ?? (text.includes(".") ? "dmy" : "mdy")),
      ];
};

/** The one that cuts the most lines into the same number of parts. */
const separatorOf = (text: string) => {
  const lines = text.replaceAll(/"[^"]*"/gu, "").split(/[\r\n]+/u);
  const fit = (separator: string) => {
    const widths = lines.map((line) => line.split(separator).length);
    const same = Map.groupBy(widths, (width) => width);
    same.delete(1);
    return Math.max(0, ...same.values().map(({ length }) => length));
  };
  // If a semicolon and a comma both fit, the comma is a part of the numbers.
  return ["\t", ";", "|"].reduce(
    (best, one) => (fit(one) >= Math.max(1, fit(best)) ? one : best),
    ",",
  );
};
const MARKS: Readonly<Record<string, string>> = {
  fffe: "utf-16le",
  feff: "utf-16be",
};

export const openCsv = Effect.fnUntraced(function* (
  chunks: ReadonlyArray<Uint8Array>,
  source: Source,
) {
  const [first = new Uint8Array()] = chunks;
  const encoding =
    MARKS[first.slice(0, 2).toHex()] ??
    // Excel on Windows writes the other one.
    (isUtf8(Buffer.concat(chunks)) ? "utf-8" : "windows-1252");
  const start = new TextDecoder(encoding).decode(first);
  if (start.includes("\0") || start.trimStart().startsWith("<")) {
    return yield* failed("This is no .xlsx, .csv or .tsv file");
  }
  const { header = 1, separator } = source;
  const delimiter =
    separator === "tab" ? "\t" : (separator ?? separatorOf(start));
  const rows = bytesOf(chunks).pipe(
    Stream.decodeText({ encoding }),
    Stream.pipeThroughChannel(Csv.decodeString({ delimiter })),
    Stream.catchTag("CsvError", ({ line, message }) =>
      Stream.fail(failed(`Line ${line}: ${message}`)),
    ),
    Stream.zipWithIndex,
    Stream.map(([cells, index]) => ({ row: index + 1, cells })),
  );

  const isGuess = delimiter === "," && separator === undefined;
  /** The first row that the comma cuts, but not that with the names. */
  let cut: string | undefined;
  /** If the first row has only one cell, or has "Paid, EUR", where the comma can be a part of the name. */
  let isOneName: boolean | undefined;
  /** If the comma can be a part of a number in each row that has one, also in the first. */
  let areNumbers = true;
  /** If each comma in the row with the names has a space after it. A row in the same form is no doubt. */
  let hasSpaces = false;
  const lookAtCommas = (cells: ReadonlyArray<string>, row: number) => {
    const [, ...others] = cells;
    if (cells.every((cell) => cell.trim() === "")) {
      return;
    }
    const isSpaced = others.every(
      (cell) => cell === "" || cell.startsWith(" "),
    );
    areNumbers &&=
      others.length === 0 || PAIR.test(amountOf(cells.join(",")).number);
    if (isOneName === undefined) {
      hasSpaces = header > 0 && others.length > 0 && isSpaced;
      isOneName = others.length === 0 || hasSpaces;
      if (header > 0) {
        return;
      }
    }
    if (others.length > 0 && !(hasSpaces && isSpaced)) {
      cut ??= `Row ${row} ${cells.join(",").slice(0, 80)} is ${cells.length} cells with \`separator\` ",", or one with ";"`;
    }
  };
  /** The columns with a code. All of such a column stays text. */
  const codes = new Set<number>();
  const doubts = new Map<number, string>();
  const columns = new Map<number, Signs>();
  const look = (cell: string, at: number, row: number) => {
    const text = cell.trim();
    const amount = amountOf(text);
    const { sign, number } = amount;
    const [one, other = one] = waysOf(amount, source);
    const place = () => `${lettersOf(at + 1)}${row} ${text}`;
    if (typeof one === "number") {
      const signs: Signs = columns.get(at) ?? new Map();
      const found = signs.get(sign) ?? { count: 0, first: place() };
      found.count++;
      columns.set(at, signs.set(sign, found));
    }
    // One 05% makes no codes of the others.
    if (sign !== "%" && CODE.test(number)) {
      codes.add(at);
    } else if (one !== other && !doubts.has(at)) {
      const [first, second] =
        typeof one === "number"
          ? ['`decimal` "."', '","']
          : ['`dates` "dmy"', '"mdy"'];
      doubts.set(
        at,
        `${place()} is ${one} with ${first}, or ${other} with ${second}`,
      );
    }
  };
  // The last row can make a code of a column, so this reads all of them before the first value goes out.
  yield* Stream.runForEachArray(rows, (some) =>
    Effect.sync(() => {
      for (const { row, cells } of some) {
        if (isGuess && row >= header) {
          lookAtCommas(cells, row);
        }
        // Up to `header` there are only names and titles. They stay as they are, and say nothing about the values.
        if (row > header) {
          cells.forEach((cell, at) => look(cell, at, row));
        }
      }
    }),
  );
  const isText = (at: number) => codes.has(at) || doubts.has(at);
  /** In these columns, an amount stays text. */
  const mixed = new Set(
    [...columns].flatMap(([at, signs]) => (isOneCurrency(signs) ? [] : at)),
  );
  const valueOf = (cell: string, at: number) => {
    const amount = amountOf(cell.trim());
    return isText(at) || (amount.sign && mixed.has(at))
      ? cell
      : (waysOf(amount, source)[0] ?? cell);
  };
  const sheet: Sheet = {
    sheet: null,
    isHidden: false,
    unsure:
      cut !== undefined && (isOneName || areNumbers)
        ? [cut]
        : [...doubts].flatMap(([at, doubt]) => (codes.has(at) ? [] : doubt)),
    currencies: new Map(
      [...columns].map(([at, signs]) => [
        at,
        isText(at) ? "" : sayCurrencies(signs),
      ]),
    ),
    rows: Stream.map(rows, ({ row, cells }) => ({
      row,
      cells: row > header ? cells.map(valueOf) : cells,
    })),
  };
  return [sheet];
});
