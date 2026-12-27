// oxlint-disable effecttsgo/unstable-api-usage -- a file without an end needs `limitBytes`, and the Effect version is pinned
import { Database } from "bun:sqlite";
import { ByteSize, Effect, FileSystem, Path, Stream } from "effect";
import { openCsv } from "./csv.ts";
import { partsOf, type Signed } from "./currency.ts";
import {
  failed,
  lettersOf,
  NOT_CALCULATED,
  type Row,
  type Sheet,
  type Source,
  type Value,
} from "./index.ts";
import { openXlsx } from "./xlsx.ts";

const ZIP = "504b0304";
/** An old .xls, and also a new file that has a password. */
const OLE = "d0cf11e0";
/** Suco looks at so many rows with something in them, to find the one with the names. */
const LOOK = 100;
/** `json_array` of SQLite takes no more. */
const MOST_COLUMNS = 1000;
const TOTAL = /^(?:(?:grand |sub-?)?total|summe|gesamt|somme|suma)\b/iu;
const TOTALS =
  "Rows that can be the sum of others, so a sum of all has them twice";
const MERGED = "Only the first cell of merged rows has the value";
const WIDER = `Suco reads only the first ${MOST_COLUMNS} columns. Rows with more`;

export const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** SQLite can throw, for example if the disk is full. */
const attempt = <A>(work: () => A) =>
  Effect.try({ try: work, catch: (cause) => failed(String(cause)) });

/** Put each row of a sheet into the table `grid`, as it is and as JSON. */
const fill = Effect.fnUntraced(function* (
  db: Database,
  grid: string,
  rows: Sheet["rows"],
) {
  const notes: Array<{ row: number; what: string; place: string }> = [];
  const start: Array<Row> = [];
  const last: Array<Row> = [];
  /** The last row with something in it, for each column. */
  const ends: Array<number> = [];
  /** The columns with a currency. */
  const signed = new Set<number>();
  db.run(`CREATE TABLE ${grid} (row INTEGER PRIMARY KEY, cells, signs)`);

  const add = ({ row, cells: all, signs: found = [], merged }: Row) => {
    if (merged) {
      notes.push({ row, what: MERGED, place: merged });
    }
    const cells = Array.from(all.keys(), (at) => {
      const value = all[at] ?? null;
      return String(value).trim() === "" ? null : value;
    });
    // A format alone can go up to the last column.
    const width = cells.findLastIndex((value) => value !== null) + 1;
    if (width === 0) {
      return;
    }
    if (width > MOST_COLUMNS) {
      const place = `${lettersOf(width)}${row}`;
      notes.push({ row, what: WIDER, place });
    }
    cells.length = Math.min(width, MOST_COLUMNS);
    const total = cells.find((value) => TOTAL.test(String(value)));
    if (total) {
      notes.push({ row, what: TOTALS, place: `row ${row} ${total}` });
    }
    cells.forEach((value, at) => {
      ends[at] = value === null ? (ends[at] ?? 0) : row;
    });
    const signs = found.some(Boolean)
      ? cells.map((_, at) => found[at] || null)
      : [];
    signs.forEach((sign, at) => sign && signed.add(at));
    if (start.length < LOOK) {
      start.push({ row, cells });
    }
    last.splice(0, last.length - 2);
    last.push({ row, cells });
    const listOf = (some: ReadonlyArray<Value>) =>
      `json_array(${some.map(() => "?").join()})`;
    // Bun keeps the statement for each number of cells.
    db.query(
      `INSERT INTO ${grid} VALUES (?, ${listOf(cells)}, ${listOf(signs)})`,
    ).run(row, ...cells, ...signs);
  };
  yield* Stream.runForEachArray(rows, (some) =>
    attempt(() => some.forEach(add)),
  );
  return { start, last, ends, notes, signed };
});
/** The first row that is nearly as wide as the widest. A title above a table has only one or two cells. */
const headerIn = (start: ReadonlyArray<Row>) => {
  const widths = start.map(
    ({ cells }) => cells.filter((value) => value !== null).length,
  );
  const widest = Math.max(...widths);
  return start[widths.findIndex((width) => width >= widest * 0.75)]?.row ?? 0;
};

/** The place and the text of a cell such as `05.10.26`, `25%` or `5,00 €`. */
const NOT_READ =
  /^\S+ (?:\d{1,4}([./-])\d{1,2}\1\d{1,4}\b|[^\p{L}]*[\p{Sc}%][^\p{L}]*$)/u;
/** How many numbers a column of `grid` has for each sign, below the row `header`. */
const signsIn = (db: Database, grid: string, header: number, at: number) => {
  const isNumber = `typeof(cells ->> ${at}) IN ('integer', 'real')`;
  return db
    .query<Signed, []>(
      `SELECT coalesce(signs ->> ${at}, '') AS sign, count(iif(${isNumber}, 1, NULL)) AS numbers, min(iif(${isNumber}, row, NULL)) AS first
        FROM ${grid} WHERE row > ${header} AND cells ->> ${at} IS NOT NULL GROUP BY 1 ORDER BY min(row)`,
    )
    .all();
};

const DATE = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*";
/** Make the table `name` of what is below the row `header`, and say what is in it. */
const describe = (
  db: Database,
  grid: string,
  name: string,
  header: number,
  found: Effect.Success<ReturnType<typeof fill>>,
) => {
  const { start, last, ends, notes, signed } = found;
  const names = start.find(({ row }) => row === header)?.cells ?? [];
  const texts = ends.map((_, at) =>
    String(names[at] ?? "")
      .replaceAll(/\s+/gu, " ")
      .trim(),
  );
  // SQLite takes `Name` and `name` for the same.
  const ofFile = new Set(texts.map((text) => text.toLowerCase()));
  const taken = new Set(["", "_row"]);
  const columns = ends.flatMap((end, at) => {
    const letters = lettersOf(at + 1);
    const text = texts[at] ?? "";
    if (text === "" && end <= header) {
      return [];
    }
    const nameOf = (wanted: string) => {
      let column = wanted;
      // A name that Suco makes must not be the one of another column in the file.
      while (
        taken.has(column.toLowerCase()) ||
        (column !== text && ofFile.has(column.toLowerCase()))
      ) {
        column = `${column} ${letters}`.trim();
      }
      taken.add(column.toLowerCase());
      return column;
    };
    // For SQLite, 5 / 2 is 2. In a spreadsheet, it is 2.5.
    const value = `iif(typeof(cells ->> ${at}) = 'integer', CAST(cells ->> ${at} AS REAL), cells ->> ${at})`;
    const { parts, what } = partsOf(
      signed.has(at) ? signsIn(db, grid, header, at) : [],
      letters,
    );
    // Also if it is split, because no other column may have this name then.
    const column = nameOf(text);
    const note = what && `${column} has amounts ${what}`;
    if (parts.length === 0) {
      return [{ letters, column, value, note }];
    }
    // So no sum, filter or order can take 5 $ for 5 €, and a query with the name in the file is an error.
    const own = parts.map(({ sign }) => ({
      letters,
      column: nameOf(`${column} ${sign || "without a sign"}`),
      value: `iif(coalesce(signs ->> ${at}, '') = '${sign.replaceAll("'", "''")}', ${value}, NULL)`,
    }));
    const all = own.map((one) => quote(one.column)).join(", ");
    return own.map((one, index) => ({
      ...one,
      note: index === 0 ? `${note}. Each has a column of its own: ${all}` : "",
    }));
  });
  const table = quote(name);
  db.run(
    `CREATE TABLE ${table} AS SELECT ${["row AS _row", ...columns.map(({ value, column }) => `${value} AS ${quote(column)}`)].join()} FROM ${grid} WHERE row > ${header}`,
  );
  const kindsOf = (column: string, letters: string) =>
    db
      .query<{ kind: string; found: number; first: string }, []>(
        `SELECT CASE typeof(${column}) WHEN 'null' THEN 'empty' WHEN 'real' THEN 'number'
            ELSE iif(${column} = '${NOT_CALCULATED}', 'uncalculated formula', iif(${column} GLOB '${DATE}', 'date', 'text'))
          END AS kind,
          count(*) AS found, rtrim('${letters}' || min(_row) || ' ' || substr(coalesce(${column}, ''), 1, 80)) AS first
          FROM ${table} GROUP BY 1 ORDER BY 2 DESC, min(_row)`,
      )
      .all();
  const known = columns.map(({ column, letters }) => ({
    name: column,
    kinds: kindsOf(quote(column), letters),
  }));
  const mixed = known.flatMap((one) => {
    const [most, ...others] = one.kinds.filter(({ kind }) => kind !== "empty");
    const notes = others.map(
      ({ kind, found, first }) =>
        `${one.name} is mostly ${most?.kind}. Cells with ${kind}: ${found}, first ${first}`,
    );
    // With `>`, such a column gives wrong rows and no error.
    return most?.kind === "text" && NOT_READ.test(most.first)
      ? [
          `${one.name} has numbers or dates that are only text, first ${most.first}`,
          ...notes,
        ]
      : notes;
  });
  const amounts = columns.map(({ note }) => note).filter(Boolean);
  // The names can go further than the rows below them.
  const below = notes.filter(
    ({ row, what }) => row > header || (row === header && what === WIDER),
  );
  const others = Map.groupBy(below, ({ what }) => what)
    .entries()
    .map(([what, some]) => `${what}: ${some.length}, first ${some[0]?.place}`);
  const [[rows] = []] = db.query(`SELECT count(*) FROM ${table}`).values();
  return {
    table: name,
    header,
    rows: Number(rows),
    columns: known,
    first: start.slice(0, 8),
    last,
    notes: [...mixed, ...amounts, ...others],
  };
};

/** Make a function that puts all sheets of some files into one SQLite file. It is gone with the scope. */
export const makeLoad = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;

  const open = Effect.fnUntraced(function* (source: Source) {
    // Only one time, because somebody can save the file while Suco reads it.
    const chunks = yield* fs.stream(source.file).pipe(
      Stream.catchTag("PlatformError", ({ message }) =>
        Stream.fail(failed(message)),
      ),
      Stream.limitBytes(ByteSize.megabytes(500), () =>
        Stream.fail(failed("It has more than 500 MB")),
      ),
      Stream.runCollect,
    );
    const type = chunks[0]?.slice(0, 4).toHex();
    if (type === OLE) {
      return yield* failed(
        "This is an old .xls, or it has a password. Save it as .xlsx without a password",
      );
    }
    const all = yield* type === ZIP
      ? openXlsx(chunks)
      : openCsv(chunks, source);
    const { sheet: wanted } = source;
    const sheets = all.filter(({ sheet }) => sheet === (wanted ?? sheet));
    const names = all.map(({ sheet }) => sheet ?? "none").join(", ");
    return sheets.length > 0
      ? sheets
      : yield* failed(`No such sheet. It has ${names}`);
  });

  return Effect.fnUntraced(function* (sources: ReadonlyArray<Source>) {
    const folder = yield* fs
      .makeTempDirectoryScoped({ prefix: "suco-spreadsheets-" })
      .pipe(Effect.mapError(({ message }) => failed(message)));
    const path = paths.join(folder, "tables.db");
    const db = yield* Effect.acquireRelease(
      attempt(() => new Database(path)),
      (one) => Effect.sync(() => one.close()),
    );
    // Nobody needs this file after a crash.
    db.run("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; BEGIN");
    /**
     * Many files have a `Sheet1`, so with more than one file, the name of the file comes first. If two have
     * the same name in other folders, it is the path that the caller gave.
     */
    const nameOf = (file: string, sheet: string | null) => {
      const plain = (path: string) => paths.parse(path).name.toLowerCase();
      const hasTwin = sources.some(
        (other) => other.file !== file && plain(other.file) === plain(file),
      );
      const name = hasTwin ? file : paths.parse(file).name;
      if (sheet === null) {
        return name;
      }
      return sources.length === 1 ? sheet : `${name} ${sheet}`;
    };
    const tables = yield* Effect.forEach(sources, (source, at) =>
      Effect.gen(function* () {
        const { file } = source;
        const sheets = yield* open(source);
        return yield* Effect.forEach(sheets, ({ rows, ...sheet }, index) =>
          Effect.gen(function* () {
            const grid = `grid_${at}_${index}`;
            const name = nameOf(file, sheet.sheet);
            const found = yield* fill(db, grid, rows);
            const { header = headerIn(found.start) } = source;
            if (header > 0 && !found.start.some(({ row }) => row === header)) {
              return yield* failed(
                `Row ${header} is empty, or after the first ${LOOK} rows with something in them`,
              );
            }
            const about = yield* attempt(() =>
              describe(db, grid, name, header, found),
            );
            const notes = [...sheet.unsure, ...about.notes];
            return { ...sheet, ...about, notes, file };
          }),
        );
      }).pipe(
        Effect.mapError(({ reason }) => failed(`${source.file}: ${reason}`)),
      ),
    );
    db.run("COMMIT");
    return { path, tables: tables.flat() };
  });
});
