// oxlint-disable effecttsgo/experimental-api-usage -- it makes ZIP files with effect/encoding, and the Effect version is pinned
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { Zip } from "effect/encoding";
import { addFor } from "./fixtures/add.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const home = mkdtempSync(join(tmpdir(), "suco-spreadsheets-test-"));
const temporary = join(home, "tmp");
beforeAll(() => {
  mkdirSync(temporary);
  addFor(home, "spreadsheets");
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const run = async (
  name: string,
  input: object,
  more: { speed?: number; suco?: typeof asProgram } = {},
): Promise<unknown> => {
  const { suco, ...around } = more;
  const { output } = await runAbility(
    name,
    input,
    { folder: home, env: { TMPDIR: temporary }, ...around },
    suco,
  );
  // Nothing of the files stays behind.
  expect(readdirSync(temporary)).toEqual([]);
  return output;
};
const read = (file: string, more = {}) =>
  run("read-spreadsheet", { files: [{ file, ...more }] });
const ask = (sql: string, ...files: ReadonlyArray<string | object>) =>
  run("query-spreadsheet", {
    sql,
    files: files.map((file) => (typeof file === "string" ? { file } : file)),
  });
const rows = (...some: ReadonlyArray<ReadonlyArray<unknown>>): unknown =>
  expect.objectContaining({ rows: some });
const failure = (reason: string) => ({
  error: { _tag: "SpreadsheetFailed", reason: expect.stringContaining(reason) },
});
const put = (name: string, content: string | Uint8Array) => {
  writeFileSync(join(home, name), content);
  return name;
};

const ZIP = (parts: Readonly<Record<string, string>>) =>
  Stream.fromIterable(
    Object.entries(parts).map(([path, text]) => Zip.file(path, text)),
  ).pipe(
    Stream.pipeThroughChannel(Zip.encode()),
    Stream.runCollect,
    Effect.map((chunks) => Buffer.concat(chunks)),
    Effect.runPromise,
  );
const RELATION =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
interface Sheet {
  readonly name: string;
  readonly rows: string;
  readonly after?: string;
  readonly state?: string;
}
/** A workbook as Excel writes it: the sheets come before the texts and the formats that they need. */
const workbook = async (
  name: string,
  sheets: ReadonlyArray<Sheet>,
  {
    strings = [],
    formats = [],
    is1904 = false,
  }: {
    strings?: ReadonlyArray<string>;
    formats?: ReadonlyArray<number | string>;
    is1904?: boolean;
  } = {},
) => {
  const codes = formats.map((format, at) =>
    typeof format === "string"
      ? [
          `<numFmt numFmtId="${164 + at}" formatCode="${format.replaceAll('"', "&quot;")}"/>`,
          164 + at,
        ]
      : ["", format],
  );
  const parts = {
    "[Content_Types].xml": "<Types/>",
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="urn:main" xmlns:r="${RELATION}"><workbookPr${is1904 ? ' date1904="1"' : ""}/><sheets>${sheets
      .map(
        ({ name: sheet, state }, at) =>
          `<sheet name="${sheet}" sheetId="${at + 1}"${state ? ` state="${state}"` : ""} r:id="rId${at + 1}"/>`,
      )
      .join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${sheets.map((_, at) => `<Relationship Id="rId${at + 1}" Target="${at % 2 ? "/xl/" : ""}worksheets/sheet${at + 1}.xml"/>`).join("")}</Relationships>`,
    ...Object.fromEntries(
      sheets.map((sheet, at) => [
        `xl/worksheets/sheet${at + 1}.xml`,
        `<worksheet xmlns="urn:main"><sheetViews><sheetView/></sheetViews><cols><col min="1" max="2"/></cols><sheetData>${sheet.rows}</sheetData>${sheet.after ?? ""}</worksheet>`,
      ]),
    ),
    "xl/styles.xml": `<styleSheet><numFmts>${codes.map(([code]) => code).join("")}</numFmts><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs><xf numFmtId="0"/>${codes.map(([, id]) => `<xf numFmtId="${id}"/>`).join("")}</cellXfs></styleSheet>`,
    "xl/sharedStrings.xml": `<sst>${strings.map((one) => `<si>${one}</si>`).join("")}</sst>`,
  };
  writeFileSync(join(home, name), await ZIP(parts));
  return name;
};
const text = (value: string) => `<c t="inlineStr"><is><t>${value}</t></is></c>`;
const number = (value: number | string, format = 0) =>
  `<c s="${format}"><v>${value}</v></c>`;
/** The cells have no place, so each comes after the last one. */
const row = (...cells: ReadonlyArray<string>) => `<row>${cells.join("")}</row>`;

/** A workbook with one sheet that has these cells. */
const table = (file: string, ...all: Array<Array<string | number>>) =>
  workbook(file, [
    {
      name: file.replace(".xlsx", ""),
      rows: all
        .map((cells) =>
          row(
            ...cells.map((value) =>
              typeof value === "number" ? number(value) : text(value),
            ),
          ),
        )
        .join(""),
    },
  ]);

type Expected = readonly [cell: string, value: unknown, kind: string];
/** Each cell is in a column of its own. */
const expectCells = async (
  cells: ReadonlyArray<Expected>,
  more: Parameters<typeof workbook>[2],
) => {
  const names = row(...cells.map((_, at) => text(`c${at}`)));
  const values = row(...cells.map(([cell]) => cell));
  await workbook("cells.xlsx", [{ name: "All", rows: names + values }], more);
  expect(await read("cells.xlsx")).toMatchObject({
    tables: [
      {
        columns: cells.map(([, , kind]) => ({ kinds: [{ kind }] })),
        last: [{ row: 1 }, { row: 2, cells: cells.map(([, value]) => value) }],
      },
    ],
  });
};

test("each kind of cell is what people see in Excel, and not how the file has it", async () => {
  const formats = [
    14,
    'dd".Day "mm\\.yyyy',
    "[$-409]h:mm:ss",
    "[h]:mm",
    10,
    "00000",
    "#,##0.00 [$€-407];[Red]-#,##0.00",
    "0.00E+00",
    "[Red]0",
    46,
    22,
    "ss.00",
    49,
    'General" days"',
    "yyyy\\-mm\\-dd hh:mm",
    20,
  ];
  const strings = [
    "<t>One</t>",
    '<r><t>Two </t></r><r><rPr><b/></rPr><t xml:space="preserve">parts</t></r><rPh sb="0" eb="1"><t>NO</t></rPh>',
  ];
  await expectCells(
    [
      [number(46_300, 1), "2026-10-05", "date"],
      [number(46_300.604166666664, 2), "2026-10-05 14:30:00", "date"],
      [number(0.35416666666666669, 3), "08:30:00", "text"],
      // LibreOffice writes 36:30 with so many digits.
      [number("1.52083333333333", 4), 36.5, "number"],
      [number(0.25, 5), 0.25, "number"],
      [number(1067, 6), "01067", "text"],
      [number(-1234.5, 7), -1234.5, "number"],
      [number(12, 8), 12, "number"],
      [number(7, 9), 7, "number"],
      [number(2, 10), 48, "number"],
      [number(59, 1), "1900-02-28", "date"],
      [number(61, 1), "1900-03-01", "date"],
      [number(46_300, 11), "2026-10-05", "date"],
      [number(46_300 + 0.5 / 86_400, 11), "2026-10-05 00:00:00.500", "date"],
      [number(0.0001, 12), "00:00:08.640", "text"],
      [number(5, 13), 5, "number"],
      [number(3, 14), 3, "number"],
      [number(-1, 1), -1, "number"],
      [number(0.5, 1), "1899-12-31 12:00:00", "date"],
      [number(0.5, 15), "1899-12-31 12:00:00", "date"],
      [number(0.5, 16), "12:00:00", "text"],
      [number(46_300.5, 16), "2026-10-05 12:00:00", "date"],
      ['<c t="s"><v>0</v></c>', "One", "text"],
      ['<c t="s"><v>1</v></c>', "Two parts", "text"],
      ['<c t="b"><v>1</v></c>', 1, "number"],
      ['<c t="e"><f>1/0</f><v>#DIV/0!</v></c>', "#DIV/0!", "text"],
      ['<c t="str"><f>A1&amp;"x"</f><v>007</v></c>', "007", "text"],
      ["<c><f>A1</f></c>", "#NOT CALCULATED", "uncalculated formula"],
      // This is what openpyxl writes.
      ["<c><f>A1</f><v/></c>", "#NOT CALCULATED", "uncalculated formula"],
      ['<c t="str"><f>IF(A1,"","x")</f><v></v></c>', null, "empty"],
      ['<c t="s"><v/></c>', null, "empty"],
      [number("1.5E+19"), 1.5e19, "number"],
      [number("0.30000000000000004"), 0.30000000000000004, "number"],
      [number("x"), "x", "text"],
      ['<c t="s"><v>9</v></c>', "#NOT FOUND", "text"],
    ],
    { formats, strings },
  );
  await expectCells(
    [
      [number(44_838, 1), "2026-10-05", "date"],
      [number(0, 1), "1904-01-01", "date"],
      [number(0, 2), "00:00:00", "text"],
    ],
    { formats: [14, "hh:mm"], is1904: true },
  );
});

test("it finds the names under a title, and says what can make a sum wrong", async () => {
  const file = await workbook("report.xlsx", [
    {
      name: "Sales",
      rows: `<row r="1"><c r="B1" t="inlineStr"><is><t>Report</t></is></c></row><row r="2"/>
          <row r="3"><c r="B3" t="inlineStr"><is><t>Total</t></is></c><c r="C3" t="inlineStr"><is><t>Paid
 on time</t></is></c><c r="AB3" t="inlineStr"><is><t>TOTAL</t></is></c></row>
          <row r="4"><c r="B4" t="inlineStr"><is><t>Ada</t></is></c><c r="C4"><v>5</v></c><c r="AB4"><v>1</v></c></row>
          <row r="7"><c r="B7"><v></v></c><c r="C7" t="inlineStr"><is><t>n/a</t></is></c><c r="AB7"><v>2</v></c></row>
          <row r="8"><c r="B8" t="inlineStr"><is><t>Subtotal</t></is></c><c r="C8"><f>SUM(C4:C7)</f><v>5</v></c><c r="D8" t="inlineStr"><is><t> </t></is></c></row>`,
      after:
        '<mergeCells count="3"><mergeCell ref="B1:AB2"/><mergeCell ref="C4:D4"/><mergeCell ref="B4:B7"/></mergeCells>',
    },
    { name: "Old", rows: row(text("x")), state: "veryHidden" },
    { name: "Nothing", rows: "" },
  ]);
  const gap = Array.from({ length: 24 }, () => null);
  expect(await read(file)).toEqual({
    tables: [
      {
        table: "Sales",
        file,
        isHidden: false,
        header: 3,
        rows: 3,
        columns: [
          {
            name: "Total",
            kinds: [
              { kind: "text", found: 2, first: "B4 Ada" },
              { kind: "empty", found: 1, first: "B7" },
            ],
          },
          {
            name: "Paid on time",
            kinds: [
              { kind: "number", found: 2, first: "C4 5.0" },
              { kind: "text", found: 1, first: "C7 n/a" },
            ],
          },
          {
            // SQLite takes `Total` and `TOTAL` for the same.
            name: "TOTAL AB",
            kinds: [
              { kind: "number", found: 2, first: "AB4 1.0" },
              { kind: "empty", found: 1, first: "AB8" },
            ],
          },
        ],
        first: [
          { row: 1, cells: [null, "Report"] },
          { row: 3, cells: [null, "Total", "Paid\n on time", ...gap, "TOTAL"] },
          { row: 4, cells: [null, "Ada", 5, ...gap, 1] },
          { row: 7, cells: [null, null, "n/a", ...gap, 2] },
          { row: 8, cells: [null, "Subtotal", 5] },
        ],
        last: [
          { row: 4, cells: [null, "Ada", 5, ...gap, 1] },
          { row: 7, cells: [null, null, "n/a", ...gap, 2] },
          { row: 8, cells: [null, "Subtotal", 5] },
        ],
        notes: [
          "Paid on time is mostly number. Cells with text: 1, first C7 n/a",
          "Rows that can be the sum of others, so a sum of all has them twice: 1, first row 8 Subtotal",
          "Only the first cell of merged rows has the value: 1, first B4:B7",
        ],
      },
      expect.objectContaining({ table: "Old", isHidden: true, rows: 0 }),
      expect.objectContaining({ table: "Nothing", rows: 0, columns: [] }),
    ],
  });
  expect(await read(file, { sheet: "Sales", header: 0 })).toMatchObject({
    tables: [
      {
        header: 0,
        rows: 5,
        columns: [{ name: "B" }, { name: "C" }, { name: "AB" }],
      },
    ],
  });
  expect(await read(file, { sheet: "Sales", header: 5 })).toMatchObject(
    failure("Row 5 is empty, or after the first 100 rows"),
  );
  expect(await read(file, { sheet: "sales" })).toMatchObject(
    failure("No such sheet. It has Sales, Old, Nothing"),
  );
});

test("no two columns get the same name, and one of the file stays where it is", async () => {
  const file = await workbook("names.xlsx", [
    {
      name: "A",
      rows:
        row(...["B", "", "Paid", "paid", "Paid D", "_row"].map(text)) +
        row(...[1, 2, 3, 4, 5, 6].map((value) => number(value))),
    },
  ]);
  const nameAnd = (name: string, first: string) => ({
    name,
    kinds: [{ kind: "number", found: 1, first }],
  });
  expect(await read(file)).toMatchObject({
    tables: [
      {
        columns: [
          nameAnd("B", "A2 1.0"),
          nameAnd("B B", "B2 2.0"),
          nameAnd("Paid", "C2 3.0"),
          nameAnd("paid D D", "D2 4.0"),
          nameAnd("Paid D", "E2 5.0"),
          nameAnd("_row F", "F2 6.0"),
        ],
      },
    ],
  });
});

test("a column named Kind or Found does not hide the kinds of another one", async () => {
  const file = await workbook("kind.xlsx", [
    {
      name: "A",
      rows:
        row(text("Kind"), text("Found"), text("Paid")) +
        row(text("order"), number(1), number(5)) +
        row(text("order"), number(1), text("n/a")) +
        row(text("order"), number(1), number(7)),
    },
  ]);
  expect(await read(file)).toMatchObject({
    tables: [
      {
        columns: [
          { name: "Kind", kinds: [{ kind: "text", found: 3 }] },
          { name: "Found", kinds: [{ kind: "number", found: 3 }] },
          {
            name: "Paid",
            kinds: [
              { kind: "number", found: 2, first: "C2 5.0" },
              { kind: "text", found: 1, first: "C3 n/a" },
            ],
          },
        ],
        notes: ["Paid is mostly number. Cells with text: 1, first C3 n/a"],
      },
    ],
  });
});

test("a sheet can go up to the last column", async () => {
  const cell = (place: string, value: string) =>
    `<c r="${place}"><v>${value}</v></c>`;
  const file = await workbook("columns.xlsx", [
    {
      // Only the format goes so far.
      name: "Format",
      rows: `<row r="1">${cell("A1", "5")}${cell("XFD1", "")}</row>`,
    },
    {
      name: "Values",
      rows:
        row(...Array.from({ length: 16_384 }, (_, at) => text(`c${at}`))) +
        row(...Array.from({ length: 16_384 }, (_, at) => number(at))),
    },
    {
      name: "Names",
      rows:
        row(...Array.from({ length: 1001 }, (_, at) => text(`c${at}`))) +
        row(number(1)),
    },
  ]);
  expect(await read(file)).toMatchObject({
    tables: [
      { first: [{ row: 1, cells: [5] }], notes: [] },
      {
        rows: 1,
        columns: { length: 1000, 999: { name: "c999" } },
        notes: [
          "Suco reads only the first 1000 columns. Rows with more: 2, first XFD1",
        ],
      },
      {
        notes: [
          "Suco reads only the first 1000 columns. Rows with more: 1, first ALM1",
        ],
      },
    ],
  });
});

test("a row that is wider than the first 100 is not lost", async () => {
  const file = await workbook("wide.xlsx", [
    {
      name: "A",
      rows:
        row(text("Id")) +
        row(number(5)).repeat(150) +
        row(number(6), number(7)),
    },
  ]);
  expect(await read(file)).toMatchObject({
    tables: [
      {
        rows: 151,
        columns: [
          { name: "Id" },
          { name: "B", kinds: [{ kind: "empty" }, { first: "B152 7.0" }] },
        ],
        first: { length: 8 },
      },
    ],
  });
});

test("a file of another program works too, with a prefix before each name", async () => {
  const file = "prefix.xlsx";
  const parts = {
    "xl/worksheets/a.xml":
      '<x:worksheet xmlns:x="urn:main"><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c></x:row><x:row r="2"><x:c r="A2"><x:v>5</x:v></x:c></x:row></x:sheetData></x:worksheet>',
    "xl/sharedStrings.xml":
      '<x:sst xmlns:x="urn:main"><x:si><x:t>Paid &amp; done</x:t></x:si></x:sst>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="R1" Target="/xl/worksheets/a.xml"/><Relationship Id="R2" Target="gone.xml"/></Relationships>',
    "xl/workbook.xml": `<x:workbook xmlns:x="urn:main" xmlns:q="${RELATION}"><x:sheets><x:sheet name="A" q:id="R1"/></x:sheets></x:workbook>`,
  };
  put(file, await ZIP(parts));
  expect(await read(file)).toMatchObject({
    tables: [{ rows: 1, columns: [{ name: "Paid & done" }] }],
  });
  const more = '<x:sheet name="Gone" q:id="R2"/></x:sheets>';
  const other = parts["xl/workbook.xml"].replace("</x:sheets>", more);
  put(file, await ZIP({ ...parts, "xl/workbook.xml": other }));
  expect(await read(file)).toMatchObject(failure("It has no xl/gone.xml"));
  expect(await read(file, { sheet: "A" })).toMatchObject({
    tables: [{ rows: 1 }],
  });
});

test("many files can have the same sheet", async () => {
  const sheets = [{ name: "Sheet1", rows: row(text("Paid")) + row(number(5)) }];
  const files = await Promise.all(
    ["may.xlsx", "june.xlsx"].map((name) => workbook(name, sheets)),
  );
  const all = files.map((file) => ({ file }));
  expect(await run("read-spreadsheet", { files: all })).toMatchObject({
    tables: [{ table: "may Sheet1" }, { table: "june Sheet1" }],
  });
  expect(
    await run("read-spreadsheet", { files: [...all, ...all] }),
  ).toMatchObject(failure('table "may Sheet1" already exists'));
});

test("two files with the same name have their paths in the names of the tables", async () => {
  mkdirSync(join(home, "old"), { recursive: true });
  const sheet = (paidThen: number) => [
    { name: "Orders", rows: row(text("Paid")) + row(number(paidThen)) },
  ];
  await workbook("same.xlsx", sheet(5));
  await workbook("old/Same.xlsx", sheet(7));
  const sql =
    'SELECT a.Paid, b.Paid FROM "same.xlsx Orders" a, "old/Same.xlsx Orders" b';
  expect(await ask(sql, "same.xlsx", "old/Same.xlsx")).toMatchObject({
    rows: [[5, 7]],
  });
});

test("another file says what to do", async () => {
  const ole = Buffer.from("d0cf11e0a1b11ae1", "hex");
  expect(await read(put("old.xls", ole))).toMatchObject(
    failure("old.xls: This is an old .xls, or it has a password"),
  );
  const ods = { mimetype: "application/x", "content.xml": "<a/>" };
  expect(await read(put("a.ods", await ZIP(ods)))).toMatchObject(
    failure("--convert-to xlsx"),
  );
  expect(await read(put("page.xls", "\n<html><table>"))).toMatchObject(
    failure("This is no .xlsx"),
  );
  expect(await read("gone.xlsx")).toMatchObject(failure("gone.xlsx: NotFound"));
  const broken = await workbook("broken.xlsx", [{ name: "A", rows: "<row>" }]);
  expect(await read(broken)).toMatchObject(failure("broken.xlsx: "));
  const cut = Buffer.from(
    await ZIP({ "xl/workbook.xml": "<workbook><sheets/>".padEnd(5000) }),
  ).subarray(0, 40);
  expect(await read(put("cut.xlsx", cut))).toMatchObject(failure("cut.xlsx: "));
});

const paid = () =>
  table(
    "paid.xlsx",
    ["Customer", "Paid", "Date"],
    ["Acme", 1234.5, "2026-10-01"],
    ["Zeta", 5, "2026-10-31 23:59:00"],
    ["Acme", 0.25, "2026-10-15"],
    ["Acme", 1000, "2026-11-01"],
    ["", 2, "2026-10-02"],
  );

test("a question gets its answer from all rows", async () => {
  const file = await paid();
  expect(
    await ask(
      `SELECT Customer, SUM(Paid) AS paid FROM paid WHERE "Date" >= '2026-10-01' AND "Date" < '2026-11-01' GROUP BY 1 ORDER BY 1; `,
      file,
    ),
  ).toEqual({
    columns: ["Customer", "paid"],
    rows: [
      [null, 2],
      ["Acme", 1234.75],
      ["Zeta", 5],
    ],
    more: false,
    tables: [{ table: "paid", file, header: 1, rows: 5, notes: [] }],
  });
  expect(
    await ask(
      "WITH a AS (SELECT * FROM paid) SELECT _row, Paid / 2, AVG(Paid) OVER (ORDER BY _row ROWS 1 PRECEDING), 0.1 + 0.2 FROM a WHERE _row > 2 AND _row < 5 -- end",
      file,
    ),
  ).toEqual(rows([3, 2.5, 5, 0.3], [4, 0.125, 2.625, 0.3]));
  expect(
    await ask(
      "SELECT SUM(Paid) / 2, SUM(iif(Paid > 5, 1, 0)) / COUNT(*), SUM(DISTINCT 2), 9007199254740993, 9e999 FROM paid WHERE _row IN (3, 5) ",
      file,
    ),
  ).toEqual(rows([502.5, 0.5, 2, "9007199254740993", "Infinity"]));
});

test("a sum over a text is an error, and no wrong number", async () => {
  const file = await table(
    "mixed.xlsx",
    ["Who", "Paid", "At"],
    ["A", 5, "08:30"],
    ["B", "n/a", "09:00"],
    ["C", 7, "10:00"],
  );
  const notes = ["Paid is mostly number. Cells with text: 1, first B3 n/a"];
  for (const sum of [
    "SUM(Paid)",
    "AVG(paid)",
    "total(Paid)",
    "SUM(Paid) OVER ()",
    "SUM(DISTINCT Paid)",
    "SUM(At)",
  ]) {
    expect(await ask(`SELECT ${sum} FROM mixed`, file)).toMatchObject(
      failure("This adds up the text"),
    );
  }
  expect(
    await ask(
      "SELECT SUM(Paid) FILTER (WHERE typeof(Paid) <> 'text'), COUNT(*) FROM mixed",
      file,
    ),
  ).toMatchObject({ rows: [[12, 3]], tables: [{ notes }] });
});

test("a text cannot hide from a sum behind a filter, a bracket or another sum", async () => {
  const file = await table(
    "hidden.xlsx",
    ["Who", "Paid"],
    ["A", 5],
    ["B", "1.234,56"],
    ["B", 100],
    ["C", 7],
  );
  for (const sql of [
    "SELECT Who, SUM(Paid) FROM hidden WHERE Who IN (SELECT Who FROM hidden GROUP BY Who HAVING AVG(iif(typeof(Paid) = 'text', NULL, Paid)) > 60) GROUP BY 1",
    "SELECT Who, SUM(/* ) */ iif(Who <> ')', (Paid), 0)) FROM hidden GROUP BY 1",
    "WITH total(who, paid) AS (SELECT Who, SUM (Paid) FROM hidden GROUP BY 1) SELECT * FROM total",
    'SELECT "sum"(Paid) FROM hidden',
    "SELECT [Sum] (Paid) FROM hidden",
    "SELECT SUM /* it's ( */ -- and (\n (/* all */ DISTINCT Paid) FROM hidden",
    "SELECT SUM(a) FROM (SELECT AVG(Paid) AS a FROM hidden GROUP BY Who)",
    "SELECT Who AS total -- (it's net)\n, SUM(Paid) FROM hidden WHERE Who = 'B'",
    "SELECT Who AS total /* (it's net) */, SUM(Paid) FROM hidden WHERE Who = 'B'",
  ]) {
    expect(await ask(sql, file)).toMatchObject(
      failure('This adds up the text "1.234,56"'),
    );
  }
  // A second statement is an error, also between two comments.
  expect(await ask("SELECT 1; /* a */ SELECT 2 /* b */", file)).toMatchObject(
    failure("syntax error"),
  );
  // It ends, although these dashes could be many comments.
  expect(
    await ask(`SELECT Who AS total ${"-".repeat(200)}\n FROM hidden`, file),
  ).toMatchObject({ columns: ["total"] });
  const good = "iif(typeof(Paid) = 'text', NULL, Paid)";
  expect(
    await ask(
      `WITH total(who, paid) AS (SELECT Who, SUM(${good}) FROM hidden GROUP BY 1)
       SELECT who, SUM(paid) OVER (ORDER BY who) FROM total; -- all; until now
       /* the end */ `,
      file,
    ),
  ).toMatchObject({
    columns: ["who", "SUM(paid) OVER (ORDER BY who)"],
    rows: [
      ["A", 5],
      ["B", 105],
      ["C", 112],
    ],
  });
});

test("a sum has at most 15 digits, as in Excel", async () => {
  const file = await table(
    "large.xlsx",
    ["Paid"],
    ...Array.from({ length: 11 }, () => [999_999_999_999_999]),
  );
  expect(await ask("SELECT SUM(Paid) FROM large", file)).toMatchObject({
    rows: [[11_000_000_000_000_000]],
  });
});

test("a wrong name is an error, also in quotes", async () => {
  const file = await table(
    "names.xlsx",
    ["Paid", 'The "big" `day`', "Total (EUR)"],
    [5, "2026-10-01", 7],
  );
  const sum = (where: string) =>
    ask(`SELECT SUM("Paid") FROM "names" WHERE ${where}`, file);
  expect(await sum(`/* it's */ "Day" >= '2026-10-01'`)).toMatchObject(
    failure("no such column: Day"),
  );
  expect(await sum(`-- it's\n "Day" >= '2026-10-01'`)).toMatchObject(
    failure("no such column: Day"),
  );
  // This is a name, and no sum.
  expect(
    await ask('SELECT "Total (EUR)", SUM("Total (EUR)") FROM names', file),
  ).toMatchObject({ rows: [[7, 7]] });
  // A text and a comment can have quotes too.
  expect(
    await sum(`"The ""big"" \`day\`" > '"' /* "no" */ AND '''"no"' <> [Paid]`),
    // The column has its name as the caller wrote it.
  ).toMatchObject({ columns: ['SUM("Paid")'], rows: [[5]] });
});

test("a query can only read, and only these tables", async () => {
  const file = await paid();
  const other = join(home, "other.db");
  for (const [sql, reason] of [
    [`ATTACH '${other}' AS x`, "syntax error"],
    ["DELETE FROM paid", "syntax error"],
    ["SELECT 1; DELETE FROM paid", "syntax error"],
    ["PRAGMA table_info(paid)", "syntax error"],
    ["SELECT load_extension('x')", "not authorized"],
    [
      "SELECT * FROM gone",
      'no such table: gone. The tables are "paid" ("Customer", "Paid", "Date")',
    ],
  ] as const) {
    expect(await ask(sql, file)).toMatchObject(failure(reason));
  }
  // SQLite takes only the first statement.
  expect(await ask(`SELECT 1) ; ATTACH '${other}' AS x; --`, file)).toEqual(
    rows([1]),
  );
  expect(readdirSync(home)).not.toContain("other.db");
});

test("the answer has only the tables that the query names, also over many files", async () => {
  const sheets = (paidThen: number) => [
    {
      name: "All &quot;2&quot;",
      rows: row(text("Paid")) + row(number(paidThen)),
    },
    { name: "Other", rows: row(text("x")) },
  ];
  const files = [
    await workbook("may.xlsx", sheets(5)),
    await workbook("june.xlsx", sheets(7)),
  ];
  expect(
    await ask(
      'SELECT a.Paid, b.Paid FROM "may All ""2""" a, "june All ""2""" b',
      ...files,
    ),
  ).toMatchObject({
    rows: [[5, 7]],
    tables: [
      { table: 'may All "2"', file: "may.xlsx" },
      { table: 'june All "2"', file: "june.xlsx" },
    ],
  });
});

const many = () =>
  table("many.xlsx", ["Id"], ...Array.from({ length: 1001 }, (_, at) => [at]));

test("a long answer says that there is more", async () => {
  const file = await many();
  expect(await ask("SELECT Id FROM many", file)).toMatchObject({
    rows: { length: 1000 },
    more: true,
  });
  expect(await ask("SELECT Id FROM many WHERE Id < 1000", file)).toMatchObject({
    rows: { length: 1000 },
    more: false,
  });
  expect(
    await ask(`SELECT printf('%.*c', 60000, 'x') FROM many LIMIT 3`, file),
  ).toMatchObject({ rows: { length: 1 }, more: true });
});

test("a query without an end is stopped", async () => {
  const input = {
    files: [{ file: await many() }],
    sql: "SELECT COUNT(*) FROM many a, many b, many c, many d",
  };
  expect(await run("query-spreadsheet", input, { speed: 100 })).toMatchObject(
    failure("not ready in two minutes"),
  );
});

/** What the second row of a CSV has, and why Suco is not sure of the others. */
const expectRow = async (
  content: string,
  expected: ReadonlyArray<unknown>,
  more: object = {},
  unsure: ReadonlyArray<string> = [],
) => {
  expect(await read(put("one.csv", content), more)).toMatchObject({
    tables: [
      {
        first: { 1: { cells: expected } },
        notes: unsure.length > 0 ? unsure : expect.anything(),
      },
    ],
  });
};

test("a CSV has a number or a date only if there is one way to read it", async () => {
  await expectRow(
    `a;b;c;d;e;f;g;h
1.234,56;31.10.2026;007;1234567890123456;-1.234.567;12,50;1,5;5
7;;8;5;2;6;x;9`,
    [
      1234.56,
      "2026-10-31",
      "007",
      "1234567890123456",
      -1_234_567,
      12.5,
      1.5,
      5,
    ],
  );
  await expectRow(
    `a|b|c|d|e|f|g|h
1,234.5|10/25/2026|0.1250|1e+3|1,234,567|2026/10/05|12E5|2026-10-06T9:05
5||1.5|2|3||25%|`,
    [
      1234.5,
      "2026-10-25",
      0.125,
      1000,
      1_234_567,
      "2026-10-05",
      "12E5",
      "2026-10-06 09:05",
    ],
  );
  // Programs write an exponent with a point, so a comma is for thousands here, or it is no number.
  await expectRow(
    `a;b;c;d;e;f;g;h
1.234E+02;1,234E+02;-1.5E-7;1E+5;1.234e+0;1.234e2;1,5E+3;1.234,5e-2`,
    [
      123.4,
      123_400,
      -1.5e-7,
      100_000,
      1.234,
      "1.234e2",
      "1,5E+3",
      "1.234,5e-2",
    ],
  );
  const small = { file: put("small.csv", "1,5e-2\n2,5e-3\n"), header: 0 };
  expect(await ask("SELECT A, B FROM small", small)).toEqual(
    rows([1, 0.05], [2, 0.005]),
  );
  // One code makes all of them codes.
  const codes = put("codes.csv", 'Zip\n01067\n80331\n"1,234"\n');
  expect(await ask("SELECT Zip FROM codes", codes)).toEqual(
    rows(["01067"], ["80331"], ["1,234"]),
  );
});

test("if a CSV can mean two things, a query fails until somebody says which", async () => {
  const doubt = `Paid,Date\n" 1,234",05/10/2026\n"12,345",6/1/26\n"5",2026-10-32`;
  await expectRow(doubt, [" 1,234", "05/10/2026"], {}, [
    'A2 1,234 is 1234 with `decimal` ".", or 1.234 with ","',
    'B2 05/10/2026 is 2026-10-05 with `dates` "dmy", or 2026-05-10 with "mdy"',
    expect.anything(),
    expect.anything(),
  ]);
  await expectRow(doubt, [1234, "2026-05-10"], { decimal: ".", dates: "mdy" });
  await expectRow(doubt, [1.234, "2026-10-05"], { decimal: ",", dates: "dmy" });
  const other = put("other.csv", "Paid\n5\n");
  expect(
    await ask("SELECT COUNT(*) FROM one, other", other, "one.csv"),
  ).toMatchObject(failure("or ask the user: one.csv: A2 1,234 is 1234 with"));
  expect(await ask("SELECT Paid FROM other", other, "one.csv")).toEqual(
    rows([5]),
  );
  expect(
    await ask("SELECT Date FROM one", {
      file: "one.csv",
      decimal: ".",
      dates: "dmy",
    }),
  ).toMatchObject({
    // A year with two digits and the 32nd are no dates here.
    rows: [["2026-10-05"], ["6/1/26"], ["2026-10-32"]],
    tables: [{ notes: [expect.stringContaining("Date is mostly ")] }],
  });
  // What does not fit stays a text, so a sum fails.
  const file = {
    file: put("wrong.csv", 'Paid\n"1,234"\n12.50\n'),
    decimal: ",",
  };
  expect(await ask("SELECT SUM(Paid) FROM wrong", file)).toMatchObject(
    failure('This adds up the text "12.50"'),
  );
});

test("with dots, the day is first, but the caller can say it is not", async () => {
  const content = "Day;x\n05.10.2026;1\n";
  await expectRow(content, ["2026-10-05", 1]);
  await expectRow(content, ["2026-05-10", 1], { dates: "mdy" });
});

test("if a comma can also be a part of a number, a query fails until somebody says what it is", async () => {
  const sum = "SELECT SUM(Paid) FROM comma";
  const paidOnly = put("comma.csv", "Paid\n5\n1,23\n2,34\n");
  for (const more of [{}, { header: 1 }]) {
    expect(await ask(sum, { file: paidOnly, ...more })).toMatchObject(
      failure(
        'comma.csv: Row 3 1,23 is 2 cells with `separator` ",", or one with ";"',
      ),
    );
  }
  expect(await ask(sum, { file: paidOnly, separator: ";" })).toEqual(
    rows([8.57]),
  );
  for (const [content, header] of [
    ["1,23\n\n2,34\n", 0],
    ["5,00 €\n6,50 €\n", 0],
    ["5,00 EUR\n6,50 EUR\n", 0],
    ["5,25%\n6,50%\n", 0],
    ["5\n1,23\n", 0],
    ["5\n1,23\n7,50 EUR\n", 0],
    ["Name\nMüller, Hans\n", 1],
    ["Paid, EUR\n1,23\n2,34\n", 1],
    // There are no names, but nobody said so.
    ["1,23\n2,34\n", 1],
    // The names are not at the start of the file, and only the end has a comma.
    [`Report, 2026\nPaid\n${"5\n".repeat(50_000)}1,23\n`, 2],
  ] as const) {
    const file = put("comma.csv", content);
    expect(
      await ask("SELECT COUNT(*) FROM comma", { file, header }),
    ).toMatchObject(failure("cells with `separator`"));
  }
  // Here, the comma can only be a separator.
  for (const [content, more] of [
    ["Id,Paid\n1,23\n2,34\n", {}],
    ["\nId,Paid\n1,57\n", {}],
    ["Id,Paid\n1, 57\n", {}],
    ["2026,Paid\n1,57\n", {}],
    ["Report\nId;Paid\n1;57\n", {}],
    ["Report\n\nId,Paid\n1,57\n", { header: 3 }],
    ["Report\nId,Paid\n1,57\n", { separator: "," }],
    ["x;Id\tPaid\n1;2\t57\n", { separator: "tab" }],
  ] as const) {
    const file = put("comma.csv", content);
    expect(await ask(sum, { file, ...more })).toEqual(rows([57]));
  }
  const spaces = { file: put("comma.csv", "Id, Name\n1, Ada\n2,\n") };
  expect(await ask("SELECT COUNT(*) FROM comma", spaces)).toEqual(rows([2]));
  const three = { file: put("comma.csv", "1,2,3\n4,5,6\n"), header: 0 };
  expect(await ask("SELECT SUM(B) FROM comma", three)).toEqual(rows([7]));
});

test("a doubt is an error in each form in which a name can stand", async () => {
  const file = put('it\'s "5" `x`.csv', "Paid;x\n1,234;1\n");
  const sure = put("sure.csv", "Paid\n5\n");
  for (const name of [
    '"IT\'S ""5"" `x`"',
    '[it\'s "5" `x`]',
    '`it\'s "5" ``x```',
    "'it''s \"5\" `x`'",
  ]) {
    const sql = `SELECT SUM(a.Paid), SUM(b.Paid) FROM sure a, ${name} b`;
    expect(await ask(sql, sure, file)).toMatchObject(
      failure("1,234 is 1234 with"),
    );
    expect(await ask(sql, sure, { file, decimal: "." })).toEqual(
      rows([5, 1234]),
    );
  }
  // If Suco finds no table in the query, it can be about each one.
  expect(await ask("SELECT 1", file)).toMatchObject(
    failure("1,234 is 1234 with"),
  );
});

test("the names and a title say nothing about the values below them", async () => {
  const months = put("months.csv", "Who;01;05/10/2026;1.10\nA;5;6;7,5\n");
  expect(
    await ask(
      'SELECT SUM("01"), SUM("05/10/2026"), "1.10" FROM months',
      months,
    ),
  ).toEqual(rows([5, 6, 7.5]));
  const file = put("title.csv", "Report;007;05/10/2026\nWho;Paid;01\nA;5;6\n");
  expect(
    await ask('SELECT Paid, "01" FROM title', { file, header: 2 }),
  ).toEqual(rows([5, 6]));
  const none = put("none.csv", "007;1,5\n8;2\n");
  expect(await ask("SELECT A, B FROM none", { file: none, header: 0 })).toEqual(
    rows(["007", 1.5], ["8", 2]),
  );
});

test("the notes say if a whole column has numbers or dates that Suco does not read", async () => {
  const file = put(
    "short.csv",
    "Day;Paid;Part;Phone;At\n05.10.26;5-6 €;10-25%;0171-12-34567;08:30\n",
  );
  const notes = ["Day", "Paid", "Part"].map((name): unknown =>
    expect.stringContaining(`${name} has numbers or dates that are only text`),
  );
  expect(
    await ask("SELECT COUNT(*) FROM short WHERE Day > '2026-10-01'", file),
  ).toMatchObject({ rows: [[0]], tables: [{ notes }] });
});

/** Each text is in a column of its own. */
const expectAmounts = async (
  amounts: Readonly<Record<string, number | string>>,
) => {
  const all = Object.keys(amounts);
  const names = all.map((_, at) => `c${at}`);
  await expectRow(
    `${names.join(";")}\n${all.join(";")}\n`,
    Object.values(amounts),
  );
};
test("an amount with a currency is a number in each form that Excel and LibreOffice write", async () => {
  await expectAmounts({
    "5,00 €": 5,
    "€5.00": 5,
    " $1,234.50 ": 1234.5,
    "5.00 USD": 5,
    "CHF 1'234.50": 1234.5,
    "1\u00A0234,50 kr.": 1234.5,
    "R$ 1.234,50": 1234.5,
    "₹12,34,567.00": 1_234_567,
    "€ 5,--": 5,
    "\u200E₪ 5.00": 5,
    "-5,00 €": -5,
    "-$5": -5,
    "$-5": -5,
    "€ 5,00-": -5,
    "($5.00)": -5,
    "$(1,234.50)": -1234.5,
    "$-   ": 0,
    "25%": 0.25,
    "-12,5 %": -0.125,
  });
  // A minus in two places, a name with a number, a part of a currency, another unit, or two of them. And it ends.
  const others = [
    "-$5-",
    "(5 €",
    "PEN 12",
    "R12.1",
    "S/5",
    "5¢",
    "5 km",
    "12 34 €",
    // Without a currency, this can be a list. And no version is a date.
    "10,20,300",
    "R12.1.2023",
    "RM12.1.2023",
    // Feet, a version and a word can look like the currencies of Hungary, South Africa and Tonga.
    "12 Ft",
    "12.50 Ft",
    "R12.15",
    "12 R",
    "12 TOP",
    "€12345678901234567",
    "$5 USD",
    `5${" ".repeat(50_000)}€ x`,
  ];
  await expectAmounts(Object.fromEntries(others.map((one) => [one, one])));
});

test("no sum has two currencies without a word", async () => {
  const sum = async (...cells: ReadonlyArray<string>) =>
    ask(
      "SELECT SUM(Paid) FROM amounts",
      put(
        "amounts.csv",
        `Id;Paid\n${cells.map((one) => `1;${one}\n`).join("")}`,
      ),
    );
  const answer = (total: number, ...notes: ReadonlyArray<string>) => ({
    rows: [[total]],
    tables: [{ notes }],
  });
  expect(await sum("5,00 €", "7,50 €")).toMatchObject(
    answer(12.5, "Paid has amounts in €: 2, first B2"),
  );
  // Somebody has typed the last one, or Excel has written the CSV from a sheet in the style of accounting.
  expect(await sum("5,00 €", "7,50 €", "1,50")).toMatchObject(
    answer(
      14,
      "Paid has amounts in €: 2, first B2, with no sign: 1, first B4. A sum takes all as €",
    ),
  );
  expect(await sum("$5", "7,50", "8,50")).toMatchObject(
    answer(
      21,
      "Paid has amounts in $: 1, first B2, with no sign: 2, first B3. A sum takes all as $",
    ),
  );
  expect(await sum("25%", "50%")).toMatchObject(answer(0.75));
  expect(await sum("25%", "05%")).toMatchObject(failure('the text "05%"'));
  for (const cells of [
    ["5,00 €", "7,50 €", "$5"],
    ["25%", "50%", "25"],
    ["25%", "50%", "5,00 €"],
  ]) {
    expect(await sum(...cells)).toMatchObject(failure("no such column: Paid"));
  }
  expect(
    await ask(
      'SELECT SUM("Paid %"), SUM("Paid €") FROM amounts',
      "amounts.csv",
    ),
  ).toMatchObject({
    rows: [[0.75, 5]],
    tables: [
      {
        notes: [
          'Paid has amounts in %: 2, first B2, in €: 1, first B4. Each has a column of its own: "Paid %", "Paid €"',
        ],
      },
    ],
  });
  expect(await sum("1,234 €")).toMatchObject(
    failure('B2 1,234 € is 1234 with `decimal` ".", or 1.234 with ","'),
  );
});

/** One column for each format of Excel, with the currency that is in it, or nothing. */
const FORMATS: ReadonlyArray<readonly [string | number, string?]> = [
  ['#,##0.00\\ "€"', "€"],
  ['_-* #,##0.00\\ "€"_-;\\-* #,##0.00\\ "€"_-;_-* "-"??\\ "€"_-;_-@_-', "€"],
  ["#,##0.00\\ [$€-407];[Red]\\-#,##0.00\\ [$€-407]", "€"],
  ["[$€-x-euro2]\\ #,##0.00", "€"],
  ["\\€0.00", "€"],
  ['General" €"', "€"],
  ["[$$-409]#,##0.00", "$"],
  ["$#,##0.00", "$"],
  ['_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)', "$"],
  ["[$CHF-807]\\ #,##0.00", "CHF"],
  ['0.00" USD"', "USD"],
  ['"CHF "0.00', "CHF"],
  ["#,##0.00\\ [$kr.-406]", "kr"],
  ["[$₹-en-IN]\\ #,##0", "₹"],
  ["[$S/.-280A]\\ 0", "S/."],
  // They show millions and thousands, but the value is in € and $.
  ['0.0,,"M€"', "€"],
  ['$0.0,"K"', "$"],
  ["[$-409]#,##0.00"],
  ["[Red]0.00"],
  ["[$Ft-40E]\\ 0", "Ft"],
  ["0.00%"],
  ['0" days"'],
  ['0" Ft"'],
  ['0.00" €/kg"'],
  // Without a code in the file, nobody knows which currency they show.
  ...[5, 6, 7, 8, 42, 44].map((id) => [id, "local currency"] as const),
  ...[37, 38, 39, 40, 41, 43].map((id) => [id] as const),
];
test("the currency in the format of a cell is in the notes, and the number stays", async () => {
  const names = FORMATS.map((_, at) => text(`c${at}`));
  const values = FORMATS.map((_, at) => number(5, at + 1));
  await workbook(
    "formats.xlsx",
    [{ name: "All", rows: row(...names) + row(...values) }],
    { formats: FORMATS.map(([format]) => format) },
  );
  const letters = (at: number) =>
    `${at < 26 ? "" : "A"}${String.fromCharCode(65 + (at % 26))}`;
  expect(await read("formats.xlsx")).toMatchObject({
    tables: [
      {
        last: { 1: { cells: FORMATS.map(() => 5) } },
        notes: FORMATS.flatMap(([, sign], at) =>
          sign ? `c${at} has amounts in ${sign}: 1, first ${letters(at)}2` : [],
        ),
      },
    ],
  });
});

test("each currency of an .xlsx has a column of its own, and one can have amounts without a sign", async () => {
  const formats = ['0.00\\ "€"', "[$$-409]0.00", "0.00", 14, "[$O'K-409]0.00"];
  const [EUR, USD, PLAIN, DAY, OK] = formats.map((_, at) => at + 1);
  // The title has another currency, and the names have the format of the amounts.
  const all = [
    row(text("Budget"), number(5000, USD)),
    row(),
    row(
      text("Who"),
      text("Paid"),
      number(2026, EUR),
      text("Fee"),
      text("Paid €"),
      text("Mix"),
    ),
    row(
      text("A"),
      number(5.5, EUR),
      number(5, EUR),
      number(1, EUR),
      text("x"),
      number(4, OK),
    ),
    row(
      text("B"),
      number(300, USD),
      number(7),
      number(2, PLAIN),
      text("y"),
      number(4, EUR),
    ),
    row(text("C"), number(7), number(-1, PLAIN), number(3)),
    row(text("D"), number(-2, EUR), '<c s="1"/>', "<c/>"),
    row(text("E"), number(46_300, DAY), "<c/>", "<c/>"),
    row(text("F"), '<c s="1"><f>B1</f></c>'),
  ];
  const file = await workbook(
    "money.xlsx",
    [{ name: "Money", rows: all.join("") }],
    { formats },
  );
  // As texts such as `5.5 €`, only the first of these was an error, and the others gave a wrong answer.
  for (const sql of [
    "SELECT SUM(Paid) FROM Money",
    "SELECT SUM(Paid * 2) FROM Money",
    "SELECT MAX(Paid) FROM Money",
    "SELECT Who FROM Money WHERE Paid > 100",
    "SELECT Who FROM Money ORDER BY Paid",
  ]) {
    expect(await ask(sql, file)).toMatchObject(
      failure(
        'no such column: Paid. The tables are "Money" ("Who", "Paid € B", "Paid $", "Paid without a sign", "2026", "Fee", "Paid €"',
      ),
    );
  }
  expect(
    await ask(
      `SELECT SUM("Paid € B"), MAX("Paid $"), SUM("2026"), SUM(Fee), COUNT("2026"), SUM("Mix O'K") FROM Money`,
      file,
    ),
  ).toEqual(rows([3.5, 300, 11, 6, 3, 4]));
  expect(await ask('SELECT Who FROM Money WHERE "Paid $" > 100', file)).toEqual(
    rows(["B"]),
  );
  expect(
    await ask(
      'SELECT "Paid without a sign" FROM Money WHERE "Paid without a sign" NOT NULL',
      file,
    ),
  ).toEqual(rows([7], ["2026-10-05"], ["#NOT CALCULATED"]));
  expect(await read(file)).toMatchObject({
    tables: [
      {
        header: 3,
        first: { 2: { cells: ["A", 5.5, 5, 1, "x", 4] } },
        // The title and the names are no amounts of the table.
        notes: expect.arrayContaining([
          'Paid has amounts in €: 2, first B4, in $: 1, first B5, with no sign: 1, first B6. Each has a column of its own: "Paid € B", "Paid $", "Paid without a sign"',
          "2026 has amounts in €: 1, first C4, with no sign: 2, first C5. A sum takes all as €",
          "Fee has amounts in €: 1, first D4, with no sign: 2, first D5. A sum takes all as €",
        ]),
      },
    ],
  });
});

test("no other column gets the name of one that is split", async () => {
  const notThere = failure("no such column: Paid. The tables are");
  const first = put("first.csv", "Paid;Id;Paid\n10,00 €;1;4\n$20;2;5\n");
  expect(await ask("SELECT SUM(Paid) FROM first", first)).toMatchObject(
    notThere,
  );
  expect(
    await ask(
      'SELECT SUM("Paid €"), SUM("Paid $"), SUM("Paid C") FROM first',
      first,
    ),
  ).toEqual(rows([10, 20, 9]));
  // The first one keeps its name, as always, and the other one is C in all of its parts.
  const last = put("last.csv", "Paid;Id;Paid\n4;1;10,00 €\n5;2;$20\n");
  expect(
    await ask(
      'SELECT SUM(Paid), SUM("Paid C €"), SUM("Paid C $") FROM last',
      last,
    ),
  ).toEqual(rows([9, 10, 20]));
});

test("a CSV can have each separator and each encoding", async () => {
  const content = 'Name\tNote\nMüller\t"Two ""big""\nlines; 1,5"\n';
  const note = 'Two "big"\nlines; 1,5';
  const utf16 = Buffer.from(`\uFEFF${content}`, "utf16le");
  const files = {
    "tab.tsv": content,
    "mark.csv": `\uFEFF${content}`,
    "little.csv": utf16,
    "big.csv": Buffer.from(utf16).swap16(),
    "windows.csv": Buffer.from(content, "latin1"),
    "comma.csv": content.replaceAll("\t", ",").replaceAll("\n", "\r\n"),
    "semicolon.csv": content.replaceAll("\t", ";"),
  };
  for (const [name, bytes] of Object.entries(files)) {
    const text = name === "comma.csv" ? note.replace("\n", "\r\n") : note;
    expect(await read(put(name, bytes))).toMatchObject({
      tables: [
        {
          columns: [{ name: "Name" }, { name: "Note" }],
          last: { 1: { cells: ["Müller", text] } },
        },
      ],
    });
  }
  const quoted = put("quoted.csv", 'Name,"a; b"\nX,"c; d"\nY,"e; f"\n');
  expect(await ask("SELECT * FROM quoted", quoted)).toEqual(
    rows([2, "X", "c; d"], [3, "Y", "e; f"]),
  );
  // Each line has one comma too.
  const both = put("both.csv", "Last, First;Paid\nB, A;5\n");
  expect(await ask("SELECT Paid FROM both", both)).toEqual(rows([5]));
  // The first 64 KB are ASCII only.
  const late = put(
    "late.csv",
    Buffer.from(`Name\n${"a\n".repeat(50_000)}Müller\n`, "latin1"),
  );
  expect(await ask("SELECT Name FROM late WHERE Name <> 'a'", late)).toEqual(
    rows(["Müller"]),
  );
});

test("a CSV that is none or broken is an error, and an empty one has no rows", async () => {
  expect(await read(put("bytes.csv", "a\0b"))).toMatchObject(
    failure("This is no .xlsx, .csv or .tsv file"),
  );
  expect(await read(put("quote.csv", 'a,b\n5" pipe,1'))).toMatchObject(
    failure("Line 2: Unexpected quote"),
  );
  expect(await read(put("nothing.csv", ""))).toMatchObject({
    tables: [{ table: "nothing", rows: 0 }],
  });
});

test("as a program, it ends", async () => {
  const input = {
    files: [{ file: await paid() }],
    sql: "SELECT COUNT(*) FROM paid",
  };
  expect(await run("query-spreadsheet", input, { suco: asProgram })).toEqual(
    rows([5]),
  );
});
