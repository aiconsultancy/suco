import { Equal, Option, type Schema, SchemaAST } from "effect";
import {
  canMeet,
  choicesOf,
  isOpen,
  itemOf,
  lookUp,
  misfitOf,
  nameOf,
  type Typed,
  unionOf,
} from "./types.ts";
import {
  fieldOf,
  isFields,
  isKeyOfSuco,
  isList,
  type Known,
  plainKey,
  valueOf,
} from "./values.ts";

type Json = Schema.Json;
type Found = Option.Option<Json>;

const compare =
  (holds: (order: number) => boolean) => (found: Found, wanted: Json) =>
    Option.exists(found, (value) => {
      if (typeof value === "number" && typeof wanted === "number") {
        return holds(value - wanted);
      }
      return (
        typeof value === "string" &&
        typeof wanted === "string" &&
        // This order of the characters is the same on each computer.
        holds(Number(value > wanted) - Number(value < wanted))
      );
    });

const COMPARE: Readonly<
  Record<string, (found: Found, wanted: Json) => boolean>
> = {
  $lt: compare((order) => order < 0),
  $lte: compare((order) => order <= 0),
  $gt: compare((order) => order > 0),
  $gte: compare((order) => order >= 0),
};
const OPERATORS = ["$in", "$not", "$exists", ...Object.keys(COMPARE)];

/** Whether a condition is a value to compare with, such as from a `$from`. */
const isReference = (condition: Json) =>
  isFields(condition) &&
  ["$from", "$text", "$lines"].some((key) => Object.hasOwn(condition, key));

/** Whether a list from outside has this value. Its items are data, and never conditions. */
const isIn = (found: Found, list: Found) =>
  Option.exists(
    list,
    (items) =>
      isList(items) &&
      items.some((item) => Equal.equals(found, Option.some(item))),
  );

const operationHolds = (
  found: Found,
  operator: string,
  wanted: Json,
  known: Known,
): boolean => {
  switch (operator) {
    case "$in":
      return isReference(wanted)
        ? isIn(found, valueOf(wanted, known))
        : isList(wanted) && wanted.some((one) => holds(found, one, known));
    case "$not":
      return !holds(found, wanted, known);
    case "$exists":
      return Option.isSome(found) === wanted;
    default:
      return Option.exists(
        valueOf(wanted, known),
        (value) => COMPARE[operator]?.(found, value) === true,
      );
  }
};

/** Whether a condition of the file is true for a value. */
export const holds = (found: Found, condition: Json, known: Known): boolean => {
  if (!isFields(condition) || isReference(condition)) {
    const wanted = valueOf(condition, known);
    return Option.isSome(wanted) && Equal.equals(found, wanted);
  }
  return Object.entries(condition).every(([key, wanted]) =>
    isKeyOfSuco(key)
      ? operationHolds(found, key, wanted, known)
      : holds(Option.flatMap(found, fieldOf(plainKey(key))), wanted, known),
  );
};

/** Gets the type of a value in a condition, and reports itself what is wrong there. */
type TypeOf = (value: Json) => Typed;

const problemOfOperation = (
  it: Typed,
  operator: string,
  wanted: Json,
  typeOf: TypeOf,
): string | undefined => {
  switch (operator) {
    case "$in": {
      if (isReference(wanted)) {
        const items = choicesOf(typeOf(wanted).ast).flatMap((one) =>
          SchemaAST.isArrays(one) ? [itemOf(one)] : [one].filter(isOpen),
        );
        return items.length === 0
          ? "$in needs a list"
          : canBe(it, unionOf(items));
      }
      if (!isList(wanted) || wanted.length === 0) {
        return "$in needs a list";
      }
      const problems = wanted.map((one) => problemOf(it, one, typeOf));
      return problems.includes(undefined) ? undefined : problems[0];
    }
    case "$not":
      return problemOf(it, wanted, typeOf);
    case "$exists":
      return typeof wanted === "boolean"
        ? undefined
        : "$exists needs true or false";
    default: {
      const { ast } = typeOf(wanted);
      const isOrdered = choicesOf(ast).some(
        (one) =>
          isOpen(one) ||
          misfitOf(one, SchemaAST.string) === undefined ||
          misfitOf(one, SchemaAST.number) === undefined,
      );
      return isOrdered
        ? canBe(it, ast)
        : `${operator} needs a number or a text`;
    }
  }
};

const canBe = ({ ast }: Typed, wanted: SchemaAST.AST) => {
  if (canMeet(ast, wanted)) {
    return undefined;
  }
  const [name, other] = [nameOf(ast), nameOf(wanted)];
  return name === other
    ? `it is never like this: ${misfitOf(wanted, ast) ?? "an item of a list is never in this place"}`
    : `${name} is never ${other}`;
};

/**
 * Why a condition makes no sense for a value of this type, or can never be true. Undefined if it is
 * fine.
 */
export const problemOf = (
  it: Typed,
  condition: Json,
  typeOf: TypeOf,
): string | undefined => {
  if (!isFields(condition) || isReference(condition)) {
    return canBe(it, typeOf(condition).ast);
  }
  const keys = Object.keys(condition);
  const ofSuco = keys.filter(isKeyOfSuco);
  const unknown = ofSuco.find((key) => !OPERATORS.includes(key));
  if (unknown !== undefined) {
    return `Suco does not know ${unknown}, only ${OPERATORS.join(", ")}`;
  }
  if (ofSuco.length > 0 && ofSuco.length < keys.length) {
    return `${ofSuco.join(", ")} cannot be beside a field`;
  }
  for (const [key, wanted] of Object.entries(condition)) {
    const name = plainKey(key);
    const field = isKeyOfSuco(key) ? it : lookUp(it, name);
    if (field === undefined) {
      return `there is no field "${name}"`;
    }
    const problem = isKeyOfSuco(key)
      ? problemOfOperation(it, key, wanted, typeOf)
      : problemOf(field, wanted, typeOf);
    if (problem !== undefined) {
      return isKeyOfSuco(key) ? problem : `"${name}": ${problem}`;
    }
  }
  return undefined;
};

/** Whether a condition compares with a value that Suco knows only when the workflow runs. */
const needsRun = (condition: Json): boolean =>
  isReference(condition) ||
  Object.values(isFields(condition) || isList(condition) ? condition : []).some(
    needsRun,
  );

/** What is certain about a value if a condition is true for it. */
export interface Fact {
  readonly path: string;
  readonly isThere: boolean;
  readonly canBeNull: boolean;
}

/** What is certain about the values at `path` and below it, if this condition is true. */
export const factsIn = (condition: Json, path: string): ReadonlyArray<Fact> => {
  const below =
    isFields(condition) && !isReference(condition)
      ? Object.entries(condition)
      : [];
  return [
    {
      path,
      // This is so for each value that it compares with.
      isThere: !holds(Option.none(), condition, {}),
      canBeNull:
        below.length === 0
          ? needsRun(condition) || holds(Option.some(null), condition, {})
          : below.every(
              ([key, wanted]) =>
                !Object.hasOwn(COMPARE, key) &&
                (needsRun(wanted) ||
                  holds(Option.some(null), { [key]: wanted }, {})),
            ),
    },
    ...below.flatMap(([key, wanted]) => {
      const name = plainKey(key);
      // In a path, `a.b` is the field b of a, and never one field with this name.
      return isKeyOfSuco(key) || name.includes(".")
        ? []
        : factsIn(wanted, `${path}.${name}`);
    }),
  ];
};
