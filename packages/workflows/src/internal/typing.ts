import { Schema, SchemaAST } from "effect";
import {
  choicesOf,
  codecOf,
  isOpen,
  leavesOf,
  lookUp,
  nameOf,
  oneOf,
  type Typed,
  typed,
  worstOf,
} from "./types.ts";
import { Form, formOf, plainKey } from "./values.ts";

type Json = Schema.Json;

/**
 * The input and the steps so far, by name. In a case, it also has the paths that are certainly there, such
 * as "site.certificate.daysLeft".
 */
export type Scope = ReadonlyMap<string, Typed>;

/** Report what is wrong at a place in the file. Without a problem, this does nothing. */
export type Report = (place: string, problem: string | undefined) => void;

export const quoted = (names: Iterable<string>) =>
  [...names].join(", ") || "none";

/** The type of a value after a mistake, so that one mistake gives only one problem. */
const ANYTHING = typed(Schema.Json.ast);

/**
 * Make the function that gets the type of a value in the file, and reports what is wrong in it. It adds each
 * name that the file uses to `used`. In a condition, a list has a type for each position, because it must be the
 * same as another one.
 */
export const makeTypeOf = (
  report: Report,
  used: Set<string>,
  isCondition = false,
) => {
  const typeOfPath = (
    [first = "", ...others]: ReadonlyArray<string>,
    scope: Scope,
    place: string,
  ): Typed => {
    used.add(first);
    let at = scope.get(first);
    if (at === undefined) {
      const names = [...scope.keys()].filter((name) => !name.includes("."));
      report(
        place,
        first === "last"
          ? "last is the last result that Suco has kept, so this needs keepResults at the top of the file"
          : `there is no "${first}" before this, only ${quoted(names)}`,
      );
      return ANYTHING;
    }
    let path = first;
    for (const name of others) {
      path = `${path}.${name}`;
      const field: Typed | undefined = scope.get(path) ?? lookUp(at, name);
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
   * The type of a text of values with these types. A value that can be anything can be a list, an object
   * or null when the workflow runs, and these are no text. Then the whole text is missing.
   */
  const typeOfText = (
    choices: ReadonlyArray<SchemaAST.AST>,
    maybe: Typed["maybe"],
    place: string,
  ) => {
    const wrong = choices.find(
      (one) =>
        SchemaAST.isArrays(one) ||
        SchemaAST.isObjects(one) ||
        SchemaAST.isNull(one),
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
        const all = parts.map((part, i) => {
          const here = `${place}.$text[${i}]`;
          const { ast, maybe } = typeOfPresent(part, scope, here);
          return typeOfText(choicesOf(ast), maybe, here);
        });
        return typed(SchemaAST.string, worstOf(all));
      },
      Lines: ({ list }) => {
        const here = `${place}.$lines`;
        const { ast, maybe } = typeOfPresent(list, scope, here);
        const wrong = choicesOf(ast).find(
          (one) => !SchemaAST.isArrays(one) && !isOpen(one),
        );
        report(here, wrong && `${nameOf(wrong)} is not a list`);
        return typeOfText(wrong ? [] : leavesOf(ast), maybe, here);
      },
      List: ({ items }) => {
        const all = items.map((item, i) =>
          typeOfPresent(item, scope, `${place}[${i}]`),
        );
        const { ast, maybe } = oneOf(all);
        const list = isCondition
          ? Schema.Tuple(all.map((one) => codecOf(typed(one.ast))))
          : Schema.Array(codecOf(typed(ast)));
        return typed(list.ast, maybe);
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
