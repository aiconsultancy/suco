// oxlint-disable effecttsgo/experimental-api-usage, effecttsgo/unstable-api-usage -- it reads ZIP and XML with effect/encoding, and the Effect version is pinned
import { ByteSize, DateTime, Effect, Stream } from "effect";
import { Xml, Zip } from "effect/encoding";
import { amountOf, signOf } from "./currency.ts";
import {
  bytesOf,
  failed,
  NOT_CALCULATED,
  type Row,
  type Sheet,
  type Value,
} from "./index.ts";

/** After it is unpacked, because a small file can have a part without an end. */
const MOST = ByteSize.gigabytes(1);
/** The days from the start of the calendar of Excel to 1970. */
const UNTIL_1970 = 25_569;
/** Excel shows no date after the year 9999. */
const LAST_DAY = 2_958_466;

// Some programs write `x:row` and not `row`.
const cellsIn = Xml.children("{*}c");
const valuesIn = Xml.children("{*}v");
const formulasIn = Xml.children("{*}f");
const inlinesIn = Xml.children("{*}is");
const textsIn = Xml.children("{*}t");
const runsIn = Xml.children("{*}r");
/** A text can have parts with a format of their own. */
const textOf = (element: Xml.Element) =>
  [element, ...runsIn(element)].flatMap(textsIn).map(Xml.text).join("");

const say = ({ message }: { readonly message: string }) =>
  Stream.fail(failed(message));
/** The parts of the file, each with its elements at this depth. */
const partsIn = (
  chunks: ReadonlyArray<Uint8Array>,
  depth: ReadonlyArray<"*">,
) =>
  bytesOf(chunks).pipe(
    Stream.pipeThroughChannel(Zip.decode()),
    Stream.catchTag("ZipError", say),
    Stream.map(({ header: { path }, body }) => ({
      path,
      elements: body.pipe(
        Stream.catchTag("ZipError", say),
        Stream.limitBytes(MOST, () => say({ message: `${path} is too large` })),
        Stream.pipeThroughChannel(Xml.decode({ namespaces: "strict" })),
        Stream.pipeThroughChannel(Xml.elements(depth)),
        Stream.catchTag("XmlError", say),
      ),
    })),
  );

/** Excel thinks that 1900-02-29 was a day. Old files of a Mac count from 1904. */
const dateOf = (days: number, isTime: boolean, is1904: boolean) => {
  if (days < 0 || days >= LAST_DAY) {
    return days;
  }
  const since1900 = is1904 ? days + 1462 : days + (days < 60 ? 1 : 0);
  const time = Math.round((since1900 - UNTIL_1970) * 86_400_000);
  const text = DateTime.formatIso(DateTime.makeUnsafe(time))
    .replace("T", " ")
    .replace(/(?:\.000)?Z$/u, "");
  // With a day in it, a time keeps the day, because nobody would see it otherwise.
  return isTime && days < 1 ? text.slice(11) : text.replace(/ 00:00:00$/u, "");
};

/** Gives a number as people see it with this format. */
const formatOf = (id: number, code: string, is1904: boolean) => {
  const bare = code.replaceAll(/"[^"]*"|[\\_*]./gu, "");
  if (id === 46 || /\[(?:h+|m+|s+)\]/iu.test(bare)) {
    // A duration, in hours.
    return (value: number) => Number((value * 24).toPrecision(12));
  }
  const plain = bare.replaceAll(/\[[^\]]*\]/gu, "");
  // Excel has these dates without a code. 27 to 36 and 50 to 58 are for East Asia.
  const isDate =
    /^(?:1[4-9]|2[0-27-9]|3[0-6]|4[57]|5[0-8])$/u.test(String(id)) ||
    (/[ymdhs]/iu.test(plain) && !/[#?0]/u.test(plain.replace(/s\.0+/iu, "")));
  const isTime =
    /^(?:1[89]|2[01]|3[2-5]|4[57])$/u.test(String(id)) ||
    (/[hs]/iu.test(plain) && !/[yd]/iu.test(plain));
  if (isDate) {
    return (value: number) => dateOf(value, isTime, is1904);
  }
  // Only zeros are for a code, such as 01067.
  return (value: number, text: string) =>
    /^0{2,}$/u.test(plain) ? text.padStart(plain.length, "0") : value;
};

/**
 * The currency in a format such as `[$€-407]`, `"€"` or `_($* #,##0.00_)`. Without a code in the file, the built-in
 * formats 5 to 8, 42 and 44 mean the currency of the computer that opens it. So it can be another one than €.
 */
const signIn = (id: number, code: string) => {
  if (code === "") {
    return [5, 6, 7, 8, 42, 44].includes(id) ? "local currency" : "";
  }
  const [, named] =
    /\[\$[\u200E\u200F]?([^\]\u200E\u200F-]+)/u.exec(code) ?? [];
  if (named !== undefined) {
    return signOf(named.trim());
  }
  const [positive = ""] = code.split(";");
  const plain = positive.replaceAll(/\[[^\]]*\]|[_*].|["\\%]/gu, "");
  // `0,,"M€"` shows 5000000 as 5M€. The value is in €, and not in M€.
  const isShort = /[#0?],+(?![#0?,])/u.test(plain);
  const [symbol] = (isShort && /(?!¢)\p{Sc}/u.exec(plain)) || [];
  const shown = plain.replace(/General|[#0?][#0?,. ]*(?:--)?/iu, "1.00");
  return symbol ?? amountOf(shown.trim()).sign;
};

interface Book {
  readonly strings: ReadonlyArray<string>;
  readonly formats: ReadonlyArray<ReturnType<typeof formatOf>>;
  readonly signs: ReadonlyArray<string>;
}
const valueOf = (element: Xml.Element, book: Book): Value => {
  const { t: type = "n", s: style = "0" } = element.attributes;
  const [text] = valuesIn(element).map(Xml.text);
  // An empty text that a formula gives has the type `str`.
  if (text === undefined || (text === "" && type !== "str")) {
    // Another program made this file, and nobody has opened it in Excel yet.
    return formulasIn(element).length > 0
      ? NOT_CALCULATED
      : inlinesIn(element).map(textOf).join("");
  }
  if (type === "s") {
    return book.strings[Number(text)] ?? "#NOT FOUND";
  }
  const value = Number(text);
  if (!["n", "b"].includes(type) || !Number.isFinite(value)) {
    return text;
  }
  const format = type === "n" ? book.formats[Number(style)] : undefined;
  return format ? format(value, text) : value;
};

/** The column of a place such as AB12. */
const columnOf = (place: string) => {
  let column = 0;
  for (let index = 0; place.charCodeAt(index) >= 65; index++) {
    column = column * 26 + place.charCodeAt(index) - 64;
  }
  return column;
};
/** What a row or a merged area gives. A place can be left out, and is after the last one then. */
const rowsOf = (element: Xml.Element, last: number, book: Book) => {
  const { r = last + 1, ref = "" } = element.attributes;
  const [, top] = /[A-Z](\d+):[A-Z]+(?!\1$)\d/u.exec(ref) ?? [];
  if (element.localName === "mergeCell" && top) {
    return [{ row: Number(top), cells: [], merged: ref }];
  }
  const cells: Array<Value> = [];
  const signs: Array<string> = [];
  for (const cell of cellsIn(element)) {
    const { r: place, s: style = "0" } = cell.attributes;
    const at = place ? columnOf(place) - 1 : cells.length;
    const value = valueOf(cell, book);
    const sign = book.signs[Number(style)];
    cells[at] = value;
    if (sign && typeof value === "number") {
      signs[at] = sign;
    }
  }
  return element.localName === "row" ? [{ row: Number(r), cells, signs }] : [];
};

const PART =
  /^xl\/(?:_rels\/)?(?:workbook|styles|(sharedstrings))\d*\.xml(?:\.rels)?$/iu;

export const openXlsx = Effect.fnUntraced(function* (
  chunks: ReadonlyArray<Uint8Array>,
) {
  const paths = new Set<string>();
  const strings: Array<string> = [];
  const found: Array<Xml.Element> = [];
  yield* Stream.runForEach(
    partsIn(chunks, ["*", "*"]),
    ({ path, elements }) => {
      paths.add(path);
      const part = PART.exec(path);
      const keep = (one: Xml.Element) =>
        part?.[1] ? strings.push(textOf(one)) : found.push(one);
      return part
        ? Stream.runForEach(elements, (one) => Effect.sync(() => keep(one)))
        : Effect.void;
    },
  );
  const all = (name: string) => found.filter((one) => one.localName === name);
  const each = (outer: string, inner: string) =>
    all(outer)
      .flatMap(Xml.children(`{*}${inner}`))
      .map(({ attributes }) => attributes);

  const codes = new Map(
    each("numFmts", "numFmt").map((one) => [
      one["numFmtId"],
      one["formatCode"],
    ]),
  );
  const is1904 = all("workbookPr").some(({ attributes: { date1904 = "" } }) =>
    ["1", "true"].includes(date1904),
  );
  const styles = each("cellXfs", "xf").map(({ numFmtId = "0" }) => ({
    id: Number(numFmtId),
    code: codes.get(numFmtId) ?? "",
  }));
  const book: Book = {
    strings,
    formats: styles.map(({ id, code }) => formatOf(id, code, is1904)),
    signs: styles.map(({ id, code }) => signIn(id, code)),
  };
  const targets = new Map(
    all("Relationship").map(({ attributes: { Id, Target = "" } }) => [
      Id,
      Target.startsWith("/") ? Target.slice(1) : `xl/${Target}`,
    ]),
  );
  const sheets = each("sheets", "sheet").map((sheet): Sheet => {
    const id = Object.keys(sheet).find((key) => key.endsWith(":id")) ?? "";
    const path = targets.get(sheet[id]) ?? "";
    const rows = partsIn(chunks, ["*", "*", "*"]).pipe(
      Stream.filter((part) => part.path === path),
      Stream.flatMap(({ elements }) => elements),
      Stream.mapAccum(
        () => 0,
        (last, one): readonly [number, ReadonlyArray<Row>] => {
          const some = rowsOf(one, last, book);
          return [some[0]?.row ?? last, some];
        },
      ),
    );
    return {
      sheet: sheet["name"] ?? "",
      isHidden: (sheet["state"] ?? "visible") !== "visible",
      unsure: [],
      rows: paths.has(path) ? rows : say({ message: `It has no ${path}` }),
    };
  });
  return sheets.length > 0
    ? sheets
    : yield* failed(
        "This has no sheets of Excel. Save it as .xlsx, for example with `soffice --headless --convert-to xlsx <file>` of LibreOffice",
      );
});
