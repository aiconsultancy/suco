import { Data, Option, Predicate, Schema } from "effect";

type Json = Schema.Json;
type Fields = Readonly<Record<string, Json>>;

/**
 * What a value of the file means. Suco reads only the file in this way, and never a value from
 * outside.
 */
export type Form = Data.TaggedEnum<{
  Data: { readonly value: boolean | null | number | string };
  From: { readonly path: ReadonlyArray<string> };
  Text: { readonly parts: ReadonlyArray<Json> };
  Lines: { readonly list: Json; readonly longest: number };
  List: { readonly items: ReadonlyArray<Json> };
  Fields: { readonly fields: Fields };
  Wrong: { readonly reason: string };
}>;
export const Form = Data.taggedEnum<Form>();

export const isList = (value: Json): value is ReadonlyArray<Json> =>
  Array.isArray(value);
export const isFields = (value: Json): value is Fields =>
  Predicate.isObject(value) && !Array.isArray(value);

/** Keys with `$` are from Suco. With `$$`, the key is data that starts with `$`. */
export const isKeyOfSuco = (key: string) => /^\$(?!\$)/u.test(key);
export const plainKey = (key: string) => key.replace(/^\$\$/u, "$");

const isOnlyLines = (fields: Fields) =>
  Object.keys(fields).every((key) => key === "$lines" || key === "$maxLength");

const linesOf = (list: Json, longest: Json = Number.MAX_SAFE_INTEGER) =>
  typeof longest === "number" && Number.isInteger(longest) && longest >= 1
    ? Form.Lines({ list, longest })
    : Form.Wrong({ reason: "$maxLength needs a positive integer" });

export const formOf = (value: Json): Form => {
  if (isList(value)) {
    return Form.List({ items: value });
  }
  if (!isFields(value)) {
    return Form.Data({ value });
  }
  const { $from: from, $text: text, $lines: list, $maxLength: most } = value;
  if (list !== undefined && isOnlyLines(value)) {
    return linesOf(list, most);
  }
  const keys = Object.keys(value);
  const [key, ...others] = keys.filter(isKeyOfSuco);
  if (key === undefined) {
    return Form.Fields({ fields: value });
  }
  if (others.length > 0 || keys.length > 1) {
    return Form.Wrong({
      reason: `${key} must be alone. For data, write $${key}`,
    });
  }
  if (typeof from === "string") {
    return Form.From({ path: from.split(".") });
  }
  if (text !== undefined && isList(text)) {
    return Form.Text({ parts: text });
  }
  return Form.Wrong({
    reason: `Suco does not know ${key} here, only $from with a text, and $text and $lines with a list`,
  });
};

/** Whether the whole value is in the file, without a reference. */
export const isData = (value: Json): boolean =>
  Form.$match(formOf(value), {
    Data: () => true,
    From: () => false,
    Text: () => false,
    Lines: () => false,
    List: ({ items }) => items.every(isData),
    Fields: ({ fields }) => Object.values(fields).every(isData),
    Wrong: () => false,
  });

/** The input and the outputs of the earlier steps, by name. */
export type Known = Fields;

export const fieldOf = (key: string) => (value: Json) =>
  isFields(value) && Object.hasOwn(value, key)
    ? Option.fromUndefinedOr(value[key])
    : Option.none();

/** Null is no text, because nobody wants to read the word "null". */
const textOf = (value: Json) =>
  Option.some(value).pipe(
    Option.filter((one) => one !== null && !Predicate.isObjectOrArray(one)),
    Option.map(String),
  );

/** The texts of a list, and of the lists in it. */
const textsOf = (value: Json): Option.Option<ReadonlyArray<string>> =>
  isList(value)
    ? Option.map(Option.all(value.map(textsOf)), (all) => all.flat())
    : Option.map(textOf(value), (text) => [text]);

/** Leave out the last lines if the text is longer than this, and say how many. */
const joined = (lines: ReadonlyArray<string>, longest: number) => {
  const text = lines.join("\n");
  if (text.length <= longest) {
    return text;
  }
  const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
  const graphemes = (value: string) =>
    Array.from(segmenter.segment(value), ({ segment }) => segment);
  const characters = graphemes(text);
  if (characters.length <= longest) {
    return text;
  }
  const more = (shown: number) => `And ${lines.length - shown} more`;
  let size = 0;
  const shown = lines.findIndex((line, i) => {
    size += graphemes(`${line}\n`).length;
    return size + more(i + 1).length > longest;
  });
  return shown === 0
    ? `${characters.slice(0, longest - 1).join("")}…`
    : [...lines.slice(0, shown), more(shown)].join("\n");
};

/** What a value in the file stands for. None if it comes from a step that was left out. */
export const valueOf = (value: Json, known: Known): Option.Option<Json> =>
  Form.$match(formOf(value), {
    Data: ({ value: data }) => Option.some(data),
    From: ({ path }) =>
      path.reduce<Option.Option<Json>>(
        (at, key) => Option.flatMap(at, fieldOf(key)),
        Option.some(known),
      ),
    Text: ({ parts }) =>
      Option.all(
        parts.map((part) =>
          // Only now can Suco know what a value is that can be anything.
          Option.flatMap(valueOf(part, known), textOf),
        ),
      ).pipe(Option.map((all) => all.join(""))),
    Lines: ({ list, longest }) =>
      valueOf(list, known).pipe(
        Option.filter(isList),
        Option.flatMap(textsOf),
        Option.map((lines) => joined(lines, longest)),
      ),
    List: ({ items }) => Option.all(items.map((item) => valueOf(item, known))),
    Fields: ({ fields }) =>
      Option.some(
        Object.fromEntries(
          Object.entries(fields).flatMap(([key, field]) =>
            Option.toArray(valueOf(field, known)).map(
              (found) => [plainKey(key), found] as const,
            ),
          ),
        ),
      ),
    Wrong: () => Option.none(),
  });
