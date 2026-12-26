import { Schema, SchemaAST } from "effect";
import {
  choicesOf,
  codecOf,
  isOpen,
  lookUp,
  nameOf,
  oneOf,
  type Typed,
  typed,
  worstOf,
} from "./types.ts";
import { Form, formOf, plainKey } from "./values.ts";

type Json = Schema.Json;

/** The input and the steps so far, by name. */
export type Scope = ReadonlyMap<string, Typed>;

/** Report what is wrong at a place in the file. Without a problem, this does nothing. */
export type Report = (place: string, problem: string | undefined) => void;

export const quoted = (names: Iterable<string>) =>
  [...names].join(", ") || "none";

/** The type of a value after a mistake, so that one mistake gives only one problem. */
const ANYTHING = typed(Schema.Json.ast);

/** Make the function that gets the type of a value in the file, and reports what is wrong in it. */
export const makeTypeOf = (report: Report) => {
  const typeOfPath = (
    [first = "", ...others]: ReadonlyArray<string>,
    scope: Scope,
    place: string,
  ): Typed => {
    let at = scope.get(first);
    if (at === undefined) {
      const known = quoted(scope.keys());
      report(place, `there is no "${first}" before this, only ${known}`);
      return ANYTHING;
    }
    for (const name of others) {
      const field = lookUp(at, name);
      if (field === undefined) {
        report(place, `${nameOf(at.ast)} has no field "${name}"`);
        return ANYTHING;
      }
      at = field;
    }
    if (SchemaAST.isNever(at.ast)) {
      report(place, `"${first}" never has a value, because it has no output`);
    }
    return at;
  };

  /**
   * The type of a part of a `$text`. A value that can be anything can be a list or an object when
   * the workflow runs, and neither is a text. Then the whole text is missing.
   */
  const typeOfPart = (part: Json, scope: Scope, place: string) => {
    const { ast, maybe } = typeOfPresent(part, scope, place);
    const choices = choicesOf(ast);
    const wrong = choices.find(
      (one) => SchemaAST.isArrays(one) || SchemaAST.isObjects(one),
    );
    report(place, wrong && `${nameOf(wrong)} cannot be a part of a text`);
    return typed(SchemaAST.string, choices.some(isOpen) ? "unknown" : maybe);
  };

  const typeOf = (value: Json, scope: Scope, place: string): Typed =>
    Form.$match(formOf(value), {
      Data: ({ value: data }) =>
        typed(data === null ? SchemaAST.null : Schema.Literal(data).ast),
      From: ({ path }) => typeOfPath(path, scope, place),
      Text: ({ parts }) => {
        const all = parts.map((part, i) =>
          typeOfPart(part, scope, `${place}.$text[${i}]`),
        );
        return typed(SchemaAST.string, worstOf(all));
      },
      List: ({ items }) => {
        const { ast, maybe } = oneOf(
          items.map((item, i) => typeOfPresent(item, scope, `${place}[${i}]`)),
        );
        return typed(Schema.Array(codecOf(typed(ast))).ast, maybe);
      },
      Fields: ({ fields }) => {
        const codecs = Object.entries(fields).map(
          ([key, field]) =>
            [
              plainKey(key),
              codecOf(typeOf(field, scope, `${place}.${key}`)),
            ] as const,
        );
        return typed(Schema.Struct(Object.fromEntries(codecs)).ast);
      },
      Wrong: ({ reason }) => {
        report(place, reason);
        return ANYTHING;
      },
    });

  /** The type of a value in a place that must have one. */
  const typeOfPresent = (value: Json, scope: Scope, place: string) => {
    const type = typeOf(value, scope, place);
    report(place, type.maybe === true ? "it can be missing" : undefined);
    return type;
  };

  return { typeOf, typeOfPresent };
};
