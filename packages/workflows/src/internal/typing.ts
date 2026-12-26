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

/** Say what is wrong at a place in the file, if something is. */
export type Report = (place: string, problem: string | undefined) => void;

export const quoted = (names: Iterable<string>) =>
  [...names].join(", ") || "none";

/** After a mistake, nothing else is wrong with the value. */
const ANYTHING = typed(Schema.Json.ast);

/** What gives the type of a value in the file, and reports what is wrong in it. */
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

  /** A text of a value that can be anything is not there if that has no text. */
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

  /** For a place that needs a value. */
  const typeOfPresent = (value: Json, scope: Scope, place: string) => {
    const type = typeOf(value, scope, place);
    report(place, type.maybe === true ? "it can be missing" : undefined);
    return type;
  };

  return { typeOf, typeOfPresent };
};
