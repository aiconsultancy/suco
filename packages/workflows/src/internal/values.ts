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

export const formOf = (value: Json): Form => {
  if (isList(value)) {
    return Form.List({ items: value });
  }
  if (!isFields(value)) {
    return Form.Data({ value });
  }
  const keys = Object.keys(value);
  const [key, ...others] = keys.filter(isKeyOfSuco);
  if (key === undefined) {
    return Form.Fields({ fields: value });
  }
  const { $from: from, $text: text } = value;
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
    reason: `Suco does not know ${key} here, only $from with a text and $text with a list`,
  });
};

/** Whether the whole value is in the file, without a reference. */
export const isData = (value: Json): boolean =>
  Form.$match(formOf(value), {
    Data: () => true,
    From: () => false,
    Text: () => false,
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
          valueOf(part, known).pipe(
            // Only now can Suco know that this is a list or an object, and not a text.
            Option.filter((value) => !Predicate.isObjectOrArray(value)),
          ),
        ),
      ).pipe(Option.map((all) => all.map(String).join(""))),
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
